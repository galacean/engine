import { ASTNode } from "../AST";
import { SymbolDataType } from "./SymbolDataType";
import { ESymbolType, SymbolInfo } from "./SymbolInfo";
import type { VarSymbol } from "./VarSymbol";

export class FnSymbol extends SymbolInfo {
  declare astNode: ASTNode.FunctionDefinition;
  readonly localVariables: readonly VarSymbol[];
  readonly calledFunctions: readonly FnSymbol[];

  constructor(
    lexeme: string,
    astNode: ASTNode.FunctionDefinition,
    localVariables: readonly VarSymbol[] = [],
    calledFunctions: readonly FnSymbol[] = []
  ) {
    const returnType = astNode.protoType.returnType;
    const { lexeme: typeName, arraySpecifier, structDeclarations } = returnType.typeSpecifier;
    const type = new SymbolDataType(returnType.type, typeName, arraySpecifier, structDeclarations);
    super(lexeme, ESymbolType.FN, astNode, type);
    this.localVariables = localVariables.slice();
    this.calledFunctions = calledFunctions.slice();
  }
}
