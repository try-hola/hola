/**
 * The LDAP probe the Authentik upgrade suite binds and searches with (`ldap-probe.ts`).
 * Hermetic: the expected bytes were produced by the `ldap3` Python library (2.9.1, with
 * pyasn1 0.6.5, BER encoder) for the same requests and responses, so a wrong tag or length
 * here fails without a real LDAP server.
 */
import { describe, test, expect } from 'bun:test';
import { createServer, type AddressInfo } from 'node:net';

import {
  LDAP_OP,
  decodeMessages,
  encodeBindRequest,
  encodeSearchRequest,
  encodeUnbindRequest,
  ldapBindAndSearch,
} from './ldap-probe';

const hex = (h: string): Buffer => Buffer.from(h, 'hex');

const BIND =
  '304802010160430201030433636e3d686f6c612d6e657874636c6f75642d6c6461702c6f753d75736572732c64633d686f6c612c64633d696e7465726e616c800970c3a47373776f7264';
const SEARCH =
  '304a0201026345041364633d686f6c612c64633d696e7465726e616c0a01020a0100020100020100010100a3130402636e040d757067726164652d616c696365300a0402636e04046d61696c';
const BIND_REFUSED = '301f020101611a0a013104000413696e76616c69642063726564656e7469616c73';
const BIND_OK = '300c02010161070a010004000400';
const ENTRY =
  '307c0201026477042d636e3d757067726164652d616c6963652c6f753d75736572732c64633d686f6c612c64633d696e7465726e616c304630150402636e310f040d757067726164652d616c696365302d04046d61696c31250412616c69636540757067726164652e74657374040f613240757067726164652e74657374';
const DONE = '300c02010265070a010004000400';
const LONG_ENTRY =
  '3082016a020107648201630418636e3d782c64633d686f6c612c64633d696e7465726e616c3082014530820141040b6465736372697074696f6e318201300482012c' +
  '64'.repeat(300);

describe('ldap-probe encoding', () => {
  test('a simple bind, a subtree equality search and an unbind match ldap3', () => {
    expect(
      encodeBindRequest(1, 'cn=hola-nextcloud-ldap,ou=users,dc=hola,dc=internal', 'pässword').toString('hex'),
    ).toBe(BIND);
    expect(
      encodeSearchRequest(2, 'dc=hola,dc=internal', { attribute: 'cn', value: 'upgrade-alice' }, [
        'cn',
        'mail',
      ]).toString('hex'),
    ).toBe(SEARCH);
    expect(encodeUnbindRequest(3).toString('hex')).toBe('30050201034200');
  });

  test('a request longer than 127 bytes uses the long length form', () => {
    const encoded = encodeBindRequest(1, `cn=${'x'.repeat(200)}`, 'p');
    expect(encoded[0]).toBe(0x30);
    expect(encoded[1]).toBe(0x81);
    expect(decodeMessages(encoded).used).toBe(encoded.length);
  });
});

describe('ldap-probe decoding', () => {
  test('reads a refused bind, an entry with several values and the end of a search', () => {
    const { messages, used } = decodeMessages(Buffer.concat([hex(BIND_REFUSED), hex(ENTRY), hex(DONE)]));
    expect(used).toBe(hex(BIND_REFUSED).length + hex(ENTRY).length + hex(DONE).length);
    expect(messages).toEqual([
      { messageId: 1, op: LDAP_OP.bindResponse, resultCode: 49, diagnostic: 'invalid credentials' },
      {
        messageId: 2,
        op: LDAP_OP.searchResultEntry,
        dn: 'cn=upgrade-alice,ou=users,dc=hola,dc=internal',
        attributes: { cn: ['upgrade-alice'], mail: ['alice@upgrade.test', 'a2@upgrade.test'] },
      },
      { messageId: 2, op: LDAP_OP.searchResultDone, resultCode: 0, diagnostic: '' },
    ]);
  });

  test('reads a long-form entry, and leaves an incomplete message for the next chunk', () => {
    const long = hex(LONG_ENTRY);
    const [entry] = decodeMessages(long).messages;
    expect(entry?.attributes).toEqual({ description: ['d'.repeat(300)] });
    expect(decodeMessages(long.subarray(0, long.length - 1))).toEqual({ messages: [], used: 0 });
  });
});

describe('ldapBindAndSearch', () => {
  /** A scripted server: answers the bind with `bindAnswer`, then the search with an entry and its end. */
  async function withServer(bindAnswer: string, run: (port: number, got: Buffer[]) => Promise<void>): Promise<void> {
    const got: Buffer[] = [];
    const server = createServer((socket) => {
      socket.on('data', (chunk: Buffer) => {
        got.push(chunk);
        for (const m of decodeMessages(chunk).messages) {
          // Answer in pieces, as a real TCP stream may arrive.
          if (m.messageId === 1) socket.write(hex(bindAnswer));
          if (m.messageId === 2) {
            const answer = Buffer.concat([hex(ENTRY), hex(DONE)]);
            socket.write(answer.subarray(0, 5));
            setTimeout(() => socket.write(answer.subarray(5)), 10);
          }
        }
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    try {
      await run((server.address() as AddressInfo).port, got);
    } finally {
      server.close();
    }
  }

  const probe = (port: number) =>
    ldapBindAndSearch({
      host: '127.0.0.1',
      port,
      bindDn: 'cn=hola-nextcloud-ldap,ou=users,dc=hola,dc=internal',
      password: 'pässword',
      baseDn: 'dc=hola,dc=internal',
      filter: { attribute: 'cn', value: 'upgrade-alice' },
      attributes: ['cn', 'mail'],
      timeoutMs: 5_000,
    });

  test('binds, searches and returns the entries', async () => {
    await withServer(BIND_OK, async (port, got) => {
      expect(await probe(port)).toEqual({
        bindResultCode: 0,
        bindDiagnostic: '',
        searchResultCode: 0,
        entries: [
          {
            dn: 'cn=upgrade-alice,ou=users,dc=hola,dc=internal',
            attributes: { cn: ['upgrade-alice'], mail: ['alice@upgrade.test', 'a2@upgrade.test'] },
          },
        ],
      });
      expect(Buffer.concat(got).subarray(0, hex(BIND).length).toString('hex')).toBe(BIND);
    });
  });

  test('a refused bind is an answer, and no search is sent', async () => {
    await withServer(BIND_REFUSED, async (port, got) => {
      expect(await probe(port)).toEqual({ bindResultCode: 49, bindDiagnostic: 'invalid credentials', entries: [] });
      expect(Buffer.concat(got).toString('hex')).toBe(BIND);
    });
  });

  test('a server that never answers is an error, not an empty result', async () => {
    const server = createServer(() => {});
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    try {
      const port = (server.address() as AddressInfo).port;
      await expect(
        ldapBindAndSearch({
          host: '127.0.0.1',
          port,
          bindDn: 'cn=a',
          password: 'b',
          baseDn: 'dc=c',
          filter: { attribute: 'cn', value: 'd' },
          timeoutMs: 200,
        }),
      ).rejects.toThrow('did not answer');
    } finally {
      server.close();
    }
  });
});
