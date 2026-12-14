import { commandOutput } from "./commands.ts";
import type { PartReducer } from "./index";
import { noFolder } from "./notices.ts";
import { imageReducer } from "./imageReducer.ts";
import { noteReducer } from "./notes.ts";
import { permissionReducer } from "./permissionReducer.ts";
import { sourcesReducer } from "./sources.ts";

/** Every part reducer, kept free of views so node's test runner can load turns.ts. */
export const PART_REDUCERS: PartReducer[] = [permissionReducer, commandOutput, noFolder, imageReducer, noteReducer, sourcesReducer];
