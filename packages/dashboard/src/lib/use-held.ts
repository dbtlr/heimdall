import { useState } from 'react';

// `value`, or while `isHeld` the one from before that. What the page says of a draft is
// held while its editor is open, so nothing under the editor moves.
export const useHeld = <T>(value: T, isHeld: boolean): T => {
  const [last, setLast] = useState(value);
  if (!isHeld && last !== value) {
    setLast(value);
  }
  return isHeld ? last : value;
};
