import { commandOutput } from "./commands.ts";
import type { PartReducer } from "./index";
import { permissionReducer } from "./permissionReducer.ts";

/** Every part reducer, kept free of views so node's test runner can load turns.ts. */
export const PART_REDUCERS: PartReducer[] = [permissionReducer, commandOutput];
