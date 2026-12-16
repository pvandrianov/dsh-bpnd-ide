import assert from 'node:assert/strict'
import { redactCommandText, redactOutputText, REDACTED } from '../src/secret-redaction.js'

function masked(text, secret) {
  assert.equal(text.includes(secret), false, `secret leaked: ${text}`)
  assert.equal(text.includes(REDACTED), true, `nothing was masked: ${text}`)
}

const commands = [
  ['mysql -u root -p s3cr3tValue', 's3cr3tValue'],
  ['mysql -u root -ps3cr3tValue', 's3cr3tValue'],
  ['mysql --password=s3cr3tValue', 's3cr3tValue'],
  ['mysql --password s3cr3tValue', 's3cr3tValue'],
  ['MYSQL_PWD=s3cr3tValue mysql -u root', 's3cr3tValue'],
  ['export DB_PASSWORD=s3cr3tValue', 's3cr3tValue'],
  ['sshpass -p s3cr3tValue ssh user@host', 's3cr3tValue'],
  ['redis-cli -a s3cr3tValue ping', 's3cr3tValue'],
  ['curl -u admin:s3cr3tValue https://example.test', 's3cr3tValue'],
  ['curl -H "Authorization: Bearer abcdef123456" https://example.test', 'abcdef123456'],
  ['curl https://user:s3cr3tValue@example.test', 's3cr3tValue'],
  ['echo ghp_123456789012345678901234', 'ghp_123456789012345678901234'],
]
for (const [command, secret] of commands) {
  masked(redactCommandText(command), secret)
}
assert.equal(
  redactCommandText('echo "mysql -u root -p s3cr3tValue"'),
  'echo "mysql -u root -p [REDACTED]"',
)

const output = [
  ['DB_PASSWORD=s3cr3tValue\n', 's3cr3tValue'],
  ['{"password": "s3cr3tValue", "user": "bob"}\n', 's3cr3tValue'],
  ['password: s3cr3tValue\n', 's3cr3tValue'],
  ['Authorization: Bearer abcdef123456\n', 'abcdef123456'],
  ['https://user:s3cr3tValue@example.test/path\n', 's3cr3tValue'],
  ['-----BEGIN OPENSSH PRIVATE KEY-----\nPEMSECRET\n-----END OPENSSH PRIVATE KEY-----\n', 'PEMSECRET'],
  ['token=ghp_123456789012345678901234\n', 'ghp_123456789012345678901234'],
  ['mysql -u root -p s3cr3tValue\n', 's3cr3tValue'],
]
for (const [text, secret] of output) {
  masked(redactOutputText(text), secret)
}

const providerVars = [
  'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY',
  'GOOGLE_APPLICATION_CREDENTIALS', 'AZURE_OPENAI_API_KEY', 'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'MISTRAL_API_KEY', 'COHERE_API_KEY',
  'GROQ_API_KEY', 'TOGETHER_API_KEY', 'FIREWORKS_API_KEY', 'DEEPSEEK_API_KEY',
  'OPENROUTER_API_KEY', 'PERPLEXITY_API_KEY', 'XAI_API_KEY', 'HF_TOKEN',
  'HUGGINGFACE_HUB_TOKEN', 'REPLICATE_API_TOKEN', 'SUPABASE_ACCESS_TOKEN',
  'SUPABASE_SERVICE_ROLE_KEY', 'POSTGRES_CONNECTION_STRING', 'DATABASE_URL',
  'MONGODB_URI', 'REDIS_URL', 'GITHUB_PERSONAL_ACCESS_TOKEN', 'SLACK_BOT_TOKEN',
  'BRAVE_API_KEY', 'NOTION_API_KEY', 'FIGMA_ACCESS_TOKEN', 'LINEAR_API_KEY',
  'CONTEXT7_API_KEY',
]
for (const name of providerVars) {
  masked(redactOutputText(`${name}=s3cr3tValue\n`), 's3cr3tValue')
}

const tokenValues = [
  'sk-proj-' + 'A'.repeat(24),
  'sk-ant-' + 'B'.repeat(24),
  'gsk_' + 'C'.repeat(24),
  'hf_' + 'D'.repeat(24),
  'xai-' + 'E'.repeat(24),
  'pplx-' + 'F'.repeat(24),
  'r8_' + 'G'.repeat(24),
  'fw_' + 'H'.repeat(24),
  'sbp_' + 'I'.repeat(24),
  'npm_' + 'J'.repeat(24),
  'dckr_pat_' + 'K'.repeat(24),
  'ya29.' + 'L'.repeat(24),
  'pypi-' + 'M'.repeat(24),
]
for (const token of tokenValues) {
  masked(redactOutputText(token), token)
}

masked(redactCommandText('$env:OPENAI_API_KEY = "s3cr3tValue"'), 's3cr3tValue')
masked(redactCommandText('setx OPENAI_API_KEY "s3cr3tValue"'), 's3cr3tValue')
masked(redactOutputText('{"mcpServers":{"github":{"env":{"GITHUB_PERSONAL_ACCESS_TOKEN":"s3cr3tValue"},"args":["--token","s3cr3tValue"]}}}\n'), 's3cr3tValue')
masked(redactOutputText('{"headers":{"X-API-Key":"s3cr3tValue"}}\n'), 's3cr3tValue')
masked(redactOutputText('DATABASE_URL=postgres://user:s3cr3tValue@db/app\n'), 's3cr3tValue')
masked(redactOutputText('//registry.npmjs.org/:_authToken=s3cr3tValue\n'), 's3cr3tValue')

const mcpConfig = `{
  "mcpServers": {
    "github": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-github", "--token", "mcpargsecret"],
      "env": { "GITHUB_PERSONAL_ACCESS_TOKEN": "mcpgithubsecret" }
    },
    "postgres": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-postgres", "postgresql://user:mcppostgressecret@localhost/db"]
    },
    "remote": {
      "url": "https://mcp.example.test/sse",
      "headers": {
        "Authorization": "Bearer mcpserversecret",
        "X-API-Key": "mcpapikeysecret"
      }
    }
  }
}`
const mcpRedacted = redactOutputText(mcpConfig)
for (const secret of [
  'mcpargsecret', 'mcpgithubsecret', 'mcppostgressecret',
  'mcpserversecret', 'mcpapikeysecret',
]) {
  assert.equal(mcpRedacted.includes(secret), false, `MCP secret leaked: ${secret}\n${mcpRedacted}`)
}
assert.match(mcpRedacted, /"GITHUB_PERSONAL_ACCESS_TOKEN": "\[REDACTED\]"/u)
assert.match(mcpRedacted, /"Authorization": "\[REDACTED\]"/u)
assert.match(mcpRedacted, /"X-API-Key": "\[REDACTED\]"/u)

const awsRedacted = redactOutputText([
  '[default]',
  'aws_access_key_id = AKIAIOSFODNN7EXAMPLE',
  'aws_secret_access_key = wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
  'aws_session_token = sessionsecretvalue',
  '',
].join('\n'))
assert.equal(awsRedacted.includes('AKIAIOSFODNN7EXAMPLE'), false)
assert.equal(awsRedacted.includes('wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'), false)
assert.equal(awsRedacted.includes('sessionsecretvalue'), false)

// Provider endpoints and model names are configuration, not secrets.
assert.equal(
  redactOutputText('OPENAI_BASE_URL=https://api.openai.com/v1\nOPENAI_MODEL=gpt-4o\n'),
  'OPENAI_BASE_URL=https://api.openai.com/v1\nOPENAI_MODEL=gpt-4o\n',
)
// Unlabeled prose is not recognizable as a secret.
assert.equal(redactOutputText('this is just a value\n'), 'this is just a value\n')
// PWD is a working-directory variable, not a password.
assert.equal(redactOutputText('PWD=/home/user\n'), 'PWD=/home/user\n')

console.log('ok   secret redaction: commands, output, URLs, PEM, tokens, providers, MCP')
