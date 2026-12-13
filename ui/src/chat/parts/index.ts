import type { ComponentType } from "react";

import type { AgentEvent } from "../../api";
import type { Part } from "../turns";
import { PermissionCard, permissionReducer } from "./PermissionCard";
import { commandOutput } from "./commands";

/**
 * Folds one streamed event into the reply so far, or hands the parts back unchanged when the event
 * is not its own. `applyEvent` runs every one of these for an event it does not handle itself.
 */
export type PartReducer = (parts: Part[], event: AgentEvent) => Part[];

/** Draws one part of a kind `TurnView` does not draw itself. */
export type PartView = ComponentType<{ part: Part }>;

/** Each level adds its reducer here: one line. */
export const PART_REDUCERS: PartReducer[] = [permissionReducer, commandOutput];

/** Each level adds the view for its part kind here: one line. */
export const PART_VIEWS: Partial<Record<Part["kind"], PartView>> = { permission: PermissionCard };
