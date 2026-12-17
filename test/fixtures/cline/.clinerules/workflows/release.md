# Release Workflow

1. Tag the release
2. Create a GitHub release:

<use_mcp_tool>
  <server_name>github-server</server_name>
  <tool_name>create_release</tool_name>
  <arguments>{"tag": "v1.2.0", "name": "Release v1.2.0", "body": "Changelog content here"}</arguments>
</use_mcp_tool>
