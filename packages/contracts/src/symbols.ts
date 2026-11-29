export const symbolCharacter='[A-Z0-9\\p{Script=Han}]';
const symbolCharacters=new RegExp(symbolCharacter,'gu');

export function normalizeSymbolQuery(value:string) {
  return (value.toUpperCase().match(symbolCharacters)??[]).slice(0,40).join('');
}
