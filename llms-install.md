# Installing mcp-broker for Cline

mcp-broker is published on npm. No build step, no API key required.

1. Add this server to `cline_mcp_settings.json`:

```json
{
  "mcpServers": {
    "mcp-broker": {
      "command": "npx",
      "args": ["-y", "@cyanmycelium/mcp-broker@1.16.0"],
      "env": {
        "MCP_BROKER_STDIO_PROVIDER": "_broker",
        "MCP_BROKER_PORT": "3000",
        "MCP_BROKER_HOST": "127.0.0.1"
      }
    }
  }
}
```

2. Restart Cline. The broker listens on http://127.0.0.1:3000 and registers
   itself under the reserved `_broker` slot: call `broker_guide` for the
   integration guide and `broker_diagnose` to check routing.
3. Providers connect outbound to ws://127.0.0.1:3000/provider/<slot>;
   clients reach a slot at http://127.0.0.1:3000/<slot>/mcp.
   One broker per port; change MCP_BROKER_PORT if 3000 is taken.
