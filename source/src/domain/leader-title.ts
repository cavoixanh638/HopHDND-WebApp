/** Exact owner-approved typo at the start of the UBND office title.
 * Do not infer a title or change the person's name; PCT and PCTT stay distinct. */
export function normalizeUbndLeaderTitle(value:string):string{
  return value.replace(/^(\s*)PCTTT(?=$|\s|[:：–-])/iu,'$1PCT TT');
}
