/**
 * One item of a details dialog's muted meta line (#260): items sit apart
 * by a "·" drawn after every item but the last, and the line wraps only
 * at those separators, so a wrapped line never starts with "·" (#635).
 */
export const META_ITEM =
    "whitespace-nowrap after:mx-1.5 after:content-['·'] last:after:content-none";
