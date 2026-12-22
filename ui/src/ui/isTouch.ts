/** True on a phone or a tablet: a finger is the main pointer, and typing brings up an on-screen keyboard. */
export const isTouch = () => typeof window !== "undefined" && window.matchMedia("(pointer: coarse) and (hover: none)").matches;
