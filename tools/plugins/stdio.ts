// Fixture contrôlée : le bon répertoire, deux arguments distincts et la variable sont nécessaires.
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { demoServer } from "../../src/plugins/notes.ts";

if (process.argv[2] !== "City notes" || process.argv[3] !== "--offline" || process.env.NOTES_CODE !== "demo-local" ||
    process.cwd() !== import.meta.dirname || process.env.OCTAVE_FIXTURE_PRIVATE) process.exit(1);
await demoServer("find-city", " · stdio").connect(new StdioServerTransport());
