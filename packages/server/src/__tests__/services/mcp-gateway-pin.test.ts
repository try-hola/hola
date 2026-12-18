/**
 * The agentgateway image is pinned in two places (spec 002, slice 03, D03-1): the Compose
 * `mcp-gateway` service and the pin file the server imports as text. A bump that edits
 * only one of them must fail here, and Dependabot must watch the pin file.
 */
import { describe, test, expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { DEFAULT_AGENTGATEWAY_IMAGE, parseAgentgatewayImagePin } from '../../services/core/platform-images';
import { composeDoc } from '../mcp/compose-helpers';

const PIN = 'ghcr.io/agentgateway/agentgateway:v1.8.1@sha256:d6298255637ec9712b02287d7eb097dc419dd2093b0946567714b51838b9b695';
const PIN_FILE = join(import.meta.dir, '../../../platform-images/agentgateway/Dockerfile');
const DEPENDABOT = join(import.meta.dir, '../../../../../.github/dependabot.yml');

describe('the agentgateway image pin', () => {
  test('the pin file parses under the strict rules and equals the default image', () => {
    const file = readFileSync(PIN_FILE, 'utf8');
    expect(parseAgentgatewayImagePin(file)).toBe(DEFAULT_AGENTGATEWAY_IMAGE);
    expect(DEFAULT_AGENTGATEWAY_IMAGE).toBe(PIN);
  });

  test('the Compose mcp-gateway image equals the pin file', () => {
    expect(composeDoc().services['mcp-gateway']?.image).toBe(DEFAULT_AGENTGATEWAY_IMAGE);
  });

  test('comments and CRLF line ends are tolerated', () => {
    expect(parseAgentgatewayImagePin(`# header\r\n\r\nFROM ${PIN}\r\n`)).toBe(PIN);
  });

  test('refuses anything but exactly one FROM of the pinned shape', () => {
    expect(() => parseAgentgatewayImagePin('')).toThrow(/exactly one FROM/);
    expect(() => parseAgentgatewayImagePin(`FROM ${PIN}\nFROM ${PIN}`)).toThrow(/exactly one FROM/);
    expect(() => parseAgentgatewayImagePin(`FROM ${PIN}\nRUN true`)).toThrow(/only a FROM/);
    expect(() => parseAgentgatewayImagePin('FROM ghcr.io/agentgateway/agentgateway:v1.8.1')).toThrow(/must pin/);
    expect(() => parseAgentgatewayImagePin('FROM ghcr.io/agentgateway/agentgateway:latest@sha256:' + 'a'.repeat(64))).toThrow(/must pin/);
    expect(() => parseAgentgatewayImagePin(`FROM other/agentgateway:v1.8.1@sha256:${'a'.repeat(64)}`)).toThrow(/must pin/);
    expect(() => parseAgentgatewayImagePin(`FROM --platform=linux/amd64 ${PIN}`)).toThrow(/must pin/);
  });

  test('Dependabot watches the pin directory with its own entry', () => {
    const text = readFileSync(DEPENDABOT, 'utf8');
    expect(text).toContain('directory: "/packages/server/platform-images/agentgateway"');
    expect(text).toContain('agentgateway-gateway');
  });
});
