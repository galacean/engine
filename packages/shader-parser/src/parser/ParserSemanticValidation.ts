import { ETokenType, ShaderRange, TypeAny } from "../common";
import { getBranchReachability, isBranchReachable } from "../common/BranchAnalysis";
import { BaseToken as Token, type BranchSignature } from "../common/BaseToken";
import { Keyword } from "../common/enums/Keyword";
import { ParserUtils } from "../ParserUtils";
import { ASTNode, TreeNode } from "./AST";
import { FnSymbol, VarSymbol } from "./symbolTable";
import { TypeSystem } from "./TypeSystem";

/**
 * A semantic failure proven from parser-owned AST and symbol facts.
 * @internal
 */
export interface ParserSemanticIssue {
  /** Stable diagnostic identifier shared by authoring and offline validation. */
  readonly code: string;
  /** Human-readable description of the proven failure. */
  readonly message: string;
  /** Source range that should be highlighted for the failure. */
  readonly location: ShaderRange;
  /** Configuration proving a conditional failure; absent for unconditional semantic rules. */
  readonly branch?: BranchSignature;
}

/**
 * Parser-owned semantic rules shared by Analyzer and offline admission.
 * @internal
 */
export class ParserSemanticValidation {
  /**
   * Collects proven semantic failures from a complete parser IR.
   * @param root - Parsed translation-unit root.
   * @returns Failures from reachable source branches in source order.
   * @internal
   */
  static collect(root: TreeNode): ParserSemanticIssue[] {
    const issues: ParserSemanticIssue[] = [];
    const pending = [root];
    while (pending.length) {
      const node = pending.pop()!;
      // Container flags inherit their first token; a leading define does not enclose later declarations.
      if (!isBranchReachable(node._branch) || node instanceof ASTNode.MacroDefine) continue;
      if (node instanceof ASTNode.AssignmentExpression) {
        const targetIssue = this.assignmentTargetIssue(node);
        const typeIssue = this.assignmentTypeIssue(node);
        if (targetIssue) issues.push(targetIssue);
        if (typeIssue) issues.push(typeIssue);
      } else if (node instanceof ASTNode.UnaryExpression || node instanceof ASTNode.PostfixExpression) {
        const issue = this.incrementTargetIssue(node);
        if (issue) issues.push(issue);
      } else if (node instanceof ASTNode.SelectionStatement) {
        const issue = this.selectionConditionIssue(node);
        if (issue) issues.push(issue);
      } else if (node instanceof ASTNode.IterationStatement) {
        const issue = this.iterationConditionIssue(node);
        if (issue) issues.push(issue);
      } else if (node instanceof ASTNode.ConditionalExpression) {
        const issue = this.ternaryConditionIssue(node);
        if (issue) issues.push(issue);
      } else if (node instanceof ASTNode.FunctionCallGeneric) {
        const issue = this.constructorIssue(node);
        if (issue) issues.push(issue);
        issues.push(...this.outputArgumentIssues(node));
      } else if (node instanceof ASTNode.FunctionDeclarator) {
        const issue = this.functionReturnTypeIssue(node);
        if (issue) issues.push(issue);
      } else if (node instanceof ASTNode.ArraySpecifier) {
        const issue = this._arraySizeIssue(node);
        if (issue) issues.push(issue);
      } else if (node instanceof ASTNode.VariableDeclarationList) {
        const issue = this._arrayInitializerIssue(node.declaration.declarator);
        if (issue) issues.push(issue);
      }
      for (let index = node.children.length - 1; index >= 0; index--) {
        const child = node.children[index];
        if (child instanceof TreeNode) pending.push(child);
      }
    }
    return issues;
  }

  /**
   * Describes why an expression cannot be modified.
   * @param node - Candidate assignment or increment target.
   * @returns A concrete reason only when every resolved symbol candidate is non-modifiable.
   * @internal
   */
  static nonAssignableReason(node: TreeNode): string | undefined {
    if (node instanceof ASTNode.ConditionalExpression && node.children.length > 1) {
      return "a ternary expression result";
    }
    if (
      (node instanceof ASTNode.LogicalOrExpression ||
        node instanceof ASTNode.LogicalXorExpression ||
        node instanceof ASTNode.LogicalAndExpression ||
        node instanceof ASTNode.InclusiveOrExpression ||
        node instanceof ASTNode.ExclusiveOrExpression ||
        node instanceof ASTNode.AndExpression ||
        node instanceof ASTNode.EqualityExpression ||
        node instanceof ASTNode.RelationalExpression ||
        node instanceof ASTNode.ShiftExpression ||
        node instanceof ASTNode.AdditiveExpression ||
        node instanceof ASTNode.MultiplicativeExpression) &&
      node.children.length > 1
    ) {
      return "a compound expression";
    }
    if (node instanceof ASTNode.UnaryExpression && node.children.length > 1) {
      return "a unary-operator result";
    }
    if (node instanceof ASTNode.FunctionCallGeneric) {
      return "a function call result";
    }
    if (node instanceof ASTNode.PostfixExpression) {
      const base = node.children[0];
      const field = node.children[2];
      if (node.children.length === 3 && base instanceof ASTNode.ExpressionAstNode && field instanceof Token) {
        const size = this._vectorComponentCount(base);
        if (size) {
          if (ParserUtils.swizzleError(base.type, field.lexeme, size)) return `an invalid swizzle '.${field.lexeme}'`;
          if (new Set(field.lexeme).size !== field.lexeme.length) {
            return `a swizzle with repeated components '.${field.lexeme}'`;
          }
        }
      }
      return base instanceof TreeNode
        ? ParserSemanticValidation.nonAssignableReason(base)
        : "an unassignable postfix expression";
    }
    if (node instanceof ASTNode.PrimaryExpression) {
      if (node.children.length === 1) {
        const child = node.children[0];
        if (child instanceof ASTNode.VariableIdentifier) return ParserSemanticValidation.nonAssignableReason(child);
        if (child instanceof Token) {
          if (child.type === ETokenType.INT_CONSTANT || child.type === ETokenType.FLOAT_CONSTANT) {
            return "a numeric literal";
          }
          if (child.type === Keyword.True || child.type === Keyword.False) return "a boolean literal";
        }
        return;
      }
      const inner = node.children[1];
      return inner instanceof TreeNode ? ParserSemanticValidation.nonAssignableReason(inner) : undefined;
    }
    if (node instanceof ASTNode.VariableIdentifier) {
      const child = node.children[0];
      if (child instanceof ASTNode.MacroCallSymbol || child instanceof ASTNode.MacroCallFunction) return;

      const symbols = node.resolvedValueSymbols();
      if (!symbols.length) return;
      let sharedReason: string | undefined;
      for (const symbol of symbols) {
        if (!(symbol instanceof VarSymbol)) return;
        const reason = symbol.isConst
          ? "a const-qualified variable"
          : TypeSystem.isSamplerType(symbol.dataType?.type)
            ? "a sampler"
            : symbol.isUniform
              ? "a uniform variable"
              : undefined;
        if (!reason) return;
        if (sharedReason && sharedReason !== reason) return "a non-modifiable variable";
        sharedReason = reason;
      }
      return sharedReason;
    }
    if (node.children.length === 1) {
      const child = node.children[0];
      if (child instanceof TreeNode) return ParserSemanticValidation.nonAssignableReason(child);
    }
    return;
  }

  private static _vectorComponentCount(node: ASTNode.ExpressionAstNode): number {
    const size = TypeSystem.vectorComponentCount(node.type);
    if (size) return size;
    if (node instanceof ASTNode.PostfixExpression && node.children.length === 3) {
      const base = node.children[0];
      const field = node.children[2];
      if (base instanceof ASTNode.ExpressionAstNode && field instanceof Token) {
        const baseSize = this._vectorComponentCount(base);
        if (baseSize && !ParserUtils.swizzleError(base.type, field.lexeme, baseSize)) {
          return field.lexeme.length > 1 ? field.lexeme.length : 0;
        }
      }
    }
    const child = node.children[node instanceof ASTNode.PrimaryExpression && node.children.length === 3 ? 1 : 0];
    if (
      (node.children.length === 1 || node instanceof ASTNode.PrimaryExpression) &&
      child instanceof ASTNode.ExpressionAstNode
    ) {
      return this._vectorComponentCount(child);
    }
    return 0;
  }

  /**
   * Validates output arguments separately for each provably reachable function declaration.
   * @param node - Function call with captured overload candidates.
   * @returns Invalid targets with their candidate's effective branch; unknown bindings remain unchecked.
   * @internal
   */
  static outputArgumentIssues(node: ASTNode.FunctionCallGeneric): ParserSemanticIssue[] {
    const argumentsNode = node.children[2];
    if (!(argumentsNode instanceof ASTNode.FunctionCallParameterList)) return [];
    const candidates = node.fnSymbols ?? (node.fnSymbol instanceof FnSymbol ? [node.fnSymbol] : []);
    if (!candidates.length) return [];
    const issues: ParserSemanticIssue[] = [];
    for (const candidate of candidates) {
      const branch = node._branch.concat(candidate.branchSignature);
      if (getBranchReachability(branch) !== "reachable") continue;
      for (let index = 0; index < argumentsNode.paramNodes.length; index++) {
        const argument = argumentsNode.paramNodes[index];
        if (!(argument instanceof TreeNode)) continue;
        const parameter = candidate.astNode.protoType.parameterList?.[index]?.astNode;
        if (
          !(parameter instanceof ASTNode.ParameterDeclaration) ||
          !(ParserUtils.hasQualifier(parameter, Keyword.OUT) || ParserUtils.hasQualifier(parameter, Keyword.INOUT))
        )
          continue;
        const reason = this.nonAssignableReason(argument);
        if (reason) {
          issues.push({
            code: "InvalidAssignmentTarget",
            message: `Cannot pass ${reason} to an out or inout parameter — the argument must be a modifiable l-value.`,
            location: argument.location,
            branch
          });
        }
      }
    }
    return issues;
  }

  /**
   * Validates an assignment target from parser-owned symbol identities.
   * @param node - Assignment expression to inspect.
   * @returns A proven invalid-target issue, or `undefined` for valid or unresolved targets.
   * @internal
   */
  static assignmentTargetIssue(node: ASTNode.AssignmentExpression): ParserSemanticIssue | undefined {
    if (node.children.length !== 3) return;
    const lhs = node.children[0];
    if (!(lhs instanceof ASTNode.ExpressionAstNode)) return;
    const reason = this.nonAssignableReason(lhs);
    return reason
      ? {
          code: "InvalidAssignmentTarget",
          message: `Cannot assign to ${reason} — the left operand of '=' must be a modifiable l-value.`,
          location: lhs.location
        }
      : undefined;
  }

  /**
   * Validates the target of a prefix or postfix increment operation.
   * @param node - Unary or postfix expression to inspect.
   * @returns A proven invalid-target issue, or `undefined` for other operators and modifiable targets.
   * @internal
   */
  static incrementTargetIssue(
    node: ASTNode.UnaryExpression | ASTNode.PostfixExpression
  ): ParserSemanticIssue | undefined {
    if (node.children.length !== 2) return;
    const prefix = node instanceof ASTNode.UnaryExpression;
    const operator = node.children[prefix ? 0 : 1];
    const operand = node.children[prefix ? 1 : 0];
    if (
      !(operator instanceof Token) ||
      (operator.type !== ETokenType.INC_OP && operator.type !== ETokenType.DEC_OP) ||
      !(operand instanceof TreeNode)
    ) {
      return;
    }
    const reason = this.nonAssignableReason(operand);
    return reason
      ? {
          code: "InvalidAssignmentTarget",
          message: `Cannot apply '${operator.lexeme}' to ${reason} — the operand of '${operator.lexeme}' must be a modifiable l-value.`,
          location: operand.location
        }
      : undefined;
  }

  /**
   * Validates assignment operand compatibility.
   * @param node - Assignment expression to inspect.
   * @returns A proven type issue, or `undefined` when compatible or unresolved.
   * @internal
   */
  static assignmentTypeIssue(node: ASTNode.AssignmentExpression): ParserSemanticIssue | undefined {
    if (node.children.length !== 3) return;
    const lhs = node.children[0];
    const operator = node.children[1];
    const rhs = node.children[2];
    if (
      !(lhs instanceof ASTNode.ExpressionAstNode) ||
      !(operator instanceof ASTNode.AssignmentOperator) ||
      !(rhs instanceof ASTNode.AssignmentExpression)
    ) {
      return;
    }
    const operatorType = (operator.children[0] as Token | undefined)?.type;
    const compoundOperator =
      operatorType === ETokenType.MUL_ASSIGN
        ? "*"
        : operatorType === ETokenType.DIV_ASSIGN
          ? "/"
          : operatorType === ETokenType.MOD_ASSIGN
            ? "%"
            : operatorType === ETokenType.ADD_ASSIGN
              ? "+"
              : operatorType === ETokenType.SUB_ASSIGN
                ? "-"
                : undefined;
    const arithmetic = compoundOperator
      ? TypeSystem.arithmeticOperation(lhs.type, rhs.type, compoundOperator)
      : undefined;
    if (arithmetic?.valid === false) {
      return {
        code: "InvalidBinaryOperands",
        message: `Operator '${compoundOperator}=' cannot combine '${TypeSystem.typeName(lhs.type)}' and '${TypeSystem.typeName(rhs.type)}'.`,
        location: node.location
      };
    }
    const assignedType = arithmetic?.resultType ?? rhs.type;
    if (!TypeSystem.isAssignable(lhs.type, assignedType)) {
      return {
        code: "AssignTypeMismatch",
        message: `Cannot assign a value of type '${TypeSystem.typeName(rhs.type)}' to '${TypeSystem.typeName(lhs.type)}'.`,
        location: node.location
      };
    }
    return;
  }

  /**
   * Validates a condition that must be a scalar boolean.
   * @param condition - Typed condition expression.
   * @param label - User-facing construct name such as `if condition`.
   * @returns A proven non-boolean issue, or `undefined` when valid or unresolved.
   * @internal
   */
  static nonBoolConditionIssue(condition: ASTNode.ExpressionAstNode, label: string): ParserSemanticIssue | undefined {
    const type = condition.type;
    if (type === TypeAny || type === Keyword.BOOL) return;
    return {
      code: "NonBoolCondition",
      message: `${label[0].toUpperCase()}${label.slice(1)} must be a bool, got '${TypeSystem.typeName(type)}'.`,
      location: condition.location
    };
  }

  /**
   * Resolves and validates an `if` condition.
   * @param node - Selection statement.
   * @returns A proven condition issue, or `undefined`.
   * @internal
   */
  static selectionConditionIssue(node: ASTNode.SelectionStatement): ParserSemanticIssue | undefined {
    const condition = node.children.find((child) => child instanceof ASTNode.ExpressionAstNode);
    return condition instanceof ASTNode.ExpressionAstNode
      ? this.nonBoolConditionIssue(condition, "'if' condition")
      : undefined;
  }

  /**
   * Resolves and validates a loop condition.
   * @param node - Iteration statement.
   * @returns A proven condition issue, or `undefined`.
   * @internal
   */
  static iterationConditionIssue(node: ASTNode.IterationStatement): ParserSemanticIssue | undefined {
    const keyword = node.children[0];
    if (!(keyword instanceof Token)) return;
    let condition: ASTNode.Condition | undefined;
    let label: string;
    if (keyword.type === Keyword.WHILE) {
      const candidate = node.children[2];
      if (candidate instanceof ASTNode.Condition) condition = candidate;
      label = "'while' condition";
    } else if (keyword.type === Keyword.FOR) {
      const rest = node.children[3];
      const optionalCondition = rest instanceof ASTNode.ForRestStatement ? rest.children[0] : undefined;
      const candidate =
        optionalCondition instanceof ASTNode.ConditionOpt && optionalCondition.children.length === 1
          ? optionalCondition.children[0]
          : undefined;
      if (candidate instanceof ASTNode.Condition) condition = candidate;
      label = "'for' condition";
    } else {
      return;
    }
    if (!condition) return;
    const children = condition.children;
    const expression =
      children.length === 1 && children[0] instanceof ASTNode.ExpressionAstNode
        ? children[0]
        : children.length === 4 && children[3] instanceof ASTNode.ExpressionAstNode
          ? children[3]
          : undefined;
    return expression instanceof ASTNode.ExpressionAstNode ? this.nonBoolConditionIssue(expression, label) : undefined;
  }

  /**
   * Validates a ternary condition.
   * @param node - Conditional expression.
   * @returns A proven condition issue, or `undefined`.
   * @internal
   */
  static ternaryConditionIssue(node: ASTNode.ConditionalExpression): ParserSemanticIssue | undefined {
    const condition = node.children.length === 5 ? node.children[0] : undefined;
    return condition instanceof ASTNode.ExpressionAstNode
      ? this.nonBoolConditionIssue(condition, "ternary condition")
      : undefined;
  }

  private static _arraySizeIssue(node: ASTNode.ArraySpecifier): ParserSemanticIssue | undefined {
    const expression = node.children[1];
    if (!(expression instanceof ASTNode.ExpressionAstNode)) return;
    const type = expression.type;
    const message =
      type !== TypeAny && type !== Keyword.INT && type !== Keyword.UINT
        ? "Array size must be an integral constant expression."
        : node.size !== undefined && node.size <= 0
          ? "Array size " + node.size + " must be greater than zero."
          : undefined;
    if (message) return { code: "InvalidArraySize", message, location: expression.location };
  }

  private static _arrayInitializerIssue(declarator: ASTNode.VariableDeclaratorInfo): ParserSemanticIssue | undefined {
    const { typeInfo, initializer, identifier } = declarator;
    const array = typeInfo.arraySpecifier;
    if (!array || !initializer || initializer.children.length !== 1) return;
    const size = ParserUtils.arrayValueSize(initializer);
    if (
      (size === undefined && initializer.type !== TypeAny) ||
      !TypeSystem.isAssignable(typeInfo.type, initializer.type) ||
      (typeof size === "number" && array.size !== undefined && size !== array.size)
    ) {
      return {
        code: "AssignTypeMismatch",
        message: "Initializer for '" + identifier.lexeme + "' must match the declared array type.",
        location: initializer.location
      };
    }
  }

  /**
   * Validates the component contract of a builtin constructor.
   * @param node - Function-call node representing a possible constructor.
   * @returns A proven constructor issue, or `undefined` when valid or unresolved.
   * @internal
   */
  static constructorIssue(node: ASTNode.FunctionCallGeneric): ParserSemanticIssue | undefined {
    const functionIdentifier = node.children[0] as ASTNode.FunctionIdentifier;
    if (!functionIdentifier.isBuiltin) return;
    const typeSpecifier = functionIdentifier.children[0] as ASTNode.TypeSpecifier;
    const list = node.children.length === 4 ? node.children[2] : undefined;
    if (typeSpecifier.arraySpecifier) {
      const array = typeSpecifier.arraySpecifier;
      const argumentsList = list instanceof ASTNode.FunctionCallParameterList ? list : undefined;
      const signature = argumentsList?.paramSig ?? [];
      if (
        !signature.includes(TypeAny) &&
        (signature.length === 0 || (array.size !== undefined && signature.length !== array.size))
      ) {
        return {
          code: "ConstructorArgCount",
          message: `Array constructor '${typeSpecifier.lexeme}' requires ${array.size ?? "at least one"} elements but received ${signature.length}.`,
          location: node.location
        };
      }
      const invalidIndex = signature.findIndex(
        (type, index) =>
          ParserUtils.arrayValueSize(argumentsList!.paramNodes[index]) !== undefined ||
          !TypeSystem.isAssignable(typeSpecifier.type, type)
      );
      if (invalidIndex >= 0) {
        return {
          code: "ConstructorArgType",
          message: `Array constructor requires elements of type '${typeSpecifier.lexeme}'.`,
          location: argumentsList!.paramNodes[invalidIndex].location
        };
      }
      return;
    }
    if (!(list instanceof ASTNode.FunctionCallParameterList)) return;
    const badIndex = list.paramSig.findIndex((type) => TypeSystem.isSamplerType(type) || typeof type === "string");
    if (badIndex >= 0) {
      const argument = list.paramNodes[badIndex];
      return {
        code: "ConstructorArgType",
        message: `Cannot construct '${TypeSystem.typeName(functionIdentifier.ident)}' from a '${TypeSystem.typeName(list.paramSig[badIndex])}' argument.`,
        location: argument instanceof TreeNode ? argument.location : list.location
      };
    }

    const matrixComponents = TypeSystem.matrixComponentCount(functionIdentifier.ident);
    const requiredComponents = TypeSystem.vectorComponentCount(functionIdentifier.ident) || matrixComponents;
    if (requiredComponents <= 0) return;
    if (matrixComponents > 0 && list.paramSig.length === 1 && TypeSystem.matrixComponentCount(list.paramSig[0]) > 0) {
      return;
    }
    if (
      matrixComponents === 0 &&
      list.paramSig.length === 1 &&
      TypeSystem.vectorComponentCount(list.paramSig[0]) >= requiredComponents
    ) {
      return;
    }
    let providedComponents = 0;
    let countable = list.paramSig.length > 0;
    for (const type of list.paramSig) {
      const components = TypeSystem.isScalarType(type)
        ? 1
        : TypeSystem.vectorComponentCount(type) || TypeSystem.matrixComponentCount(type);
      if (components === 0) {
        countable = false;
        break;
      }
      providedComponents += components;
    }
    const singleScalar = list.paramSig.length === 1 && TypeSystem.isScalarType(list.paramSig[0]);
    return countable && !singleScalar && providedComponents !== requiredComponents
      ? {
          code: "ConstructorArgCount",
          message: `Constructor '${TypeSystem.typeName(functionIdentifier.ident)}' needs ${requiredComponents} components but the arguments provide ${providedComponents}.`,
          location: list.location
        }
      : undefined;
  }

  /**
   * Validates that a function return type can be passed by value.
   * @param node - Function declarator with its exact parser-resolved return type.
   * @returns A proven opaque-return issue, or `undefined` when constructible or unresolved.
   * @internal
   */
  static functionReturnTypeIssue(node: ASTNode.FunctionDeclarator): ParserSemanticIssue | undefined {
    const returnType = node.returnType;
    const type = returnType.type;
    if (TypeSystem.isSamplerType(type)) {
      return {
        code: "NonConstructibleReturnType",
        message: `Function return type '${TypeSystem.typeName(type)}' is not constructible; samplers cannot be returned.`,
        location: returnType.location
      };
    }
    if (
      typeof type === "string" &&
      returnType.typeSpecifier.structDeclarations.some((declaration) =>
        this._structContainsSampler(declaration, new Set())
      )
    ) {
      return {
        code: "NonConstructibleReturnType",
        message: `Function return type '${type}' is not constructible; structs containing samplers cannot be returned.`,
        location: returnType.location
      };
    }
    return;
  }

  private static _structContainsSampler(
    declaration: ASTNode.StructSpecifier,
    visited: Set<ASTNode.StructSpecifier>
  ): boolean {
    if (visited.has(declaration)) return false;
    visited.add(declaration);
    for (const property of declaration.propList) {
      if (TypeSystem.isSamplerType(property.typeInfo.type)) return true;
      for (const nestedDeclaration of property.typeInfo.structDeclarations) {
        if (this._structContainsSampler(nestedDeclaration, visited)) return true;
      }
    }
    return false;
  }
}
