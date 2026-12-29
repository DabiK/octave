export const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type SessionAction = "archive" | "restore" | "delete";
export type SessionCollection = "sessions" | "archived" | "trashed";
export const MAX_SESSION_SELECTION = 100;
