import { Client as part } from "@asterick/runtime";
const all = part.default ?? part;
export default all;
export const { createRoot, hydrateRoot, version } = all;
