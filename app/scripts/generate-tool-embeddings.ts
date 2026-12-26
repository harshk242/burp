import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { join } from "path";
import { definedEntries } from "../shared/object";
import { appConfig } from "../server/config";
import { createEmbedder, toolEmbeddingText, writeToolEmbeddings, zipVectors } from "../server/embeddings";

async function main() {
  const embedder = createEmbedder(appConfig.embedding);
  if (!embedder) {
    console.error(`No API key for embedding provider "${appConfig.embedding.provider}". Set it in .env and retry.`);
    process.exit(1);
  }
  const outputPath = appConfig.tool_search.embeddings_path;

  console.log("Starting MCP server...");
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(appConfig.server.mcp_servers_base, "dist", "index.js")],
    env: definedEntries(process.env),
  });
  const client = new Client({ name: "embedding-generator", version: "1.0.0" }, { capabilities: {} });

  await client.connect(transport);
  const { tools } = await client.listTools();
  await client.close();
  console.log(`Found ${tools.length} tools`);
  if (tools.length === 0) throw new Error("MCP server listed no tools");

  const texts = tools.map((t) => toolEmbeddingText(t.name, t.description || ""));

  console.log(`Embedding with ${embedder.id}...`);
  const entries = zipVectors(texts, await embedder.embedDocuments(texts))
    .map(([text, vector], i) => ({ fullName: tools[i]!.name, text, vector }));
  const dimension = entries[0]!.vector.length; // tools is non-empty here

  await writeToolEmbeddings(outputPath, { embedder: embedder.id, dimension }, entries);
  console.log(`Wrote ${tools.length} embeddings (${embedder.id}, ${dimension} dims) to ${outputPath}`);
  process.exit(0);
}

main().catch((err) => {
  console.error("Failed:", err);
  process.exit(1);
});
