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

// Unlabeled prose is not recognizable as a secret.
assert.equal(redactOutputText('this is just a value\n'), 'this is just a value\n')
// PWD is a working-directory variable, not a password.
assert.equal(redactOutputText('PWD=/home/user\n'), 'PWD=/home/user\n')

console.log('ok   secret redaction: commands, output, URLs, PEM, known tokens')
