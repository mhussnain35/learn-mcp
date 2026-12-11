# Tool Design Comparison: Good vs. Bad

This comparison contrasts the live notes toolset in [`src/server.ts`](src/server.ts) with the deliberately flawed `do_note` tool in [`src/bad-tool-example.ts`](src/bad-tool-example.ts).

| Aspect | Bad design (`do_note`) | Good design (`list_notes`, `get_note`, `create_note`, `delete_note`) | Why the good version gets called correctly more often |
| --- | --- | --- | --- |
| **Tool names & granularity** | One overloaded `do_note` tool with an `action` string | Four focused tools: `list_notes`, `get_note`, `create_note`, `delete_note` | Clients like `claude.ai` search tool names for user words ("list notes", "delete note"). Separate tools also let read-only and destructive calls have different schemas and annotations. |
| **Descriptions** | Omitted | States what the tool does, what it returns, and what it does *not* do (e.g. `list_notes` points to `get_note` for full bodies) | The model never reads your TypeScript code—only the name, description, and schema. Clear disambiguation prevents the model from calling `list_notes` expecting full text or guessing arguments. |
| **Input schemas** | Loose `z.string()` and `z.unknown()` with no `.describe()` | Tight Zod 4 schemas: `z.enum(["call", "follow-up", "order", "general"])`, `.trim().min(1).max(...)`, defaults, and `.describe()` on every field | Invalid values (like `"urgent"` for category or `limit: 500`) are rejected before the handler runs, and `.describe()` tells the model the exact format expected. |
| **Output & context size** | Unstructured text only | `outputSchema` + `structuredContent` alongside a short text summary; `list_notes` returns paginated summaries without bodies | Returning summaries with a `cursor` keeps long conversations lean while still giving the model and future widgets typed JSON in `structuredContent`. |
| **Annotations** | None (host assumes worst case) | `readOnlyHint: true` on `list_notes` / `get_note`; `destructiveHint: true` on `delete_note` | Hosts can auto-approve safe reads and show a confirmation prompt before `delete_note` permanently removes a note. |
| **Error handling** | Opaque `'{"error":"ERR_404"}'` | `isError: true` with a clear message (`No note found with ID "...". Call list_notes to see available note IDs.`) | Instead of telling the user the server is down, the model knows how to recover on its own by calling `list_notes`. |
