/**
 * A minimal LDAPv3 client for the Docker-gated suites: one simple bind, then one subtree
 * search with an equality filter, over plain TCP (RFC 4511, BER as in X.690). It exists so a
 * suite can prove a real Authentik LDAP outpost answers without adding an LDAP library to the
 * server's dependencies or an LDAP client image to the test run. Test-only; never imported by
 * production code. `ldap-probe.test.ts` checks the encoding against bytes produced by the
 * `ldap3` Python library and the decoding against its responses.
 */
import { connect } from 'node:net';

// --- BER encoding ------------------------------------------------------------------------

function length(n: number): Buffer {
  if (n < 0x80) return Buffer.from([n]);
  const bytes: number[] = [];
  for (let v = n; v > 0; v >>= 8) bytes.unshift(v & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function tlv(tag: number, value: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), length(value.length), value]);
}

function integer(tag: number, n: number): Buffer {
  const bytes: number[] = [];
  let v = n;
  do {
    bytes.unshift(v & 0xff);
    v >>= 8;
  } while (v > 0);
  if (bytes[0]! & 0x80) bytes.unshift(0);
  return tlv(tag, Buffer.from(bytes));
}

const octets = (tag: number, s: string): Buffer => tlv(tag, Buffer.from(s, 'utf8'));
const sequence = (tag: number, ...parts: Buffer[]): Buffer => tlv(tag, Buffer.concat(parts));

const TAG = {
  integer: 0x02,
  octets: 0x04,
  enumerated: 0x0a,
  boolean: 0x01,
  sequence: 0x30,
  bindRequest: 0x60,
  bindResponse: 0x61,
  searchRequest: 0x63,
  searchResultEntry: 0x64,
  searchResultDone: 0x65,
  unbindRequest: 0x42,
  simpleAuth: 0x80,
  equalityMatch: 0xa3,
} as const;

/** An LDAPMessage carrying a simple BindRequest (LDAPv3). */
export function encodeBindRequest(messageId: number, dn: string, password: string): Buffer {
  return sequence(
    TAG.sequence,
    integer(TAG.integer, messageId),
    sequence(TAG.bindRequest, integer(TAG.integer, 3), octets(TAG.octets, dn), octets(TAG.simpleAuth, password)),
  );
}

/** An LDAPMessage carrying a subtree SearchRequest for `(attribute=value)`, returning `attributes`. */
export function encodeSearchRequest(
  messageId: number,
  baseDn: string,
  filter: { attribute: string; value: string },
  attributes: string[],
): Buffer {
  return sequence(
    TAG.sequence,
    integer(TAG.integer, messageId),
    sequence(
      TAG.searchRequest,
      octets(TAG.octets, baseDn),
      integer(TAG.enumerated, 2), // wholeSubtree
      integer(TAG.enumerated, 0), // neverDerefAliases
      integer(TAG.integer, 0), // sizeLimit
      integer(TAG.integer, 0), // timeLimit
      tlv(TAG.boolean, Buffer.from([0])), // typesOnly FALSE
      sequence(TAG.equalityMatch, octets(TAG.octets, filter.attribute), octets(TAG.octets, filter.value)),
      sequence(TAG.sequence, ...attributes.map((a) => octets(TAG.octets, a))),
    ),
  );
}

/** An LDAPMessage carrying an UnbindRequest. */
export function encodeUnbindRequest(messageId: number): Buffer {
  return sequence(TAG.sequence, integer(TAG.integer, messageId), tlv(TAG.unbindRequest, Buffer.alloc(0)));
}

// --- BER decoding ------------------------------------------------------------------------

interface Element {
  tag: number;
  value: Buffer;
}

/** One element at `offset`, or undefined when `buf` does not hold all of it yet. */
function readElement(buf: Buffer, offset: number): { element: Element; next: number } | undefined {
  if (offset + 2 > buf.length) return undefined;
  const tag = buf[offset]!;
  let len = buf[offset + 1]!;
  let pos = offset + 2;
  if (len & 0x80) {
    const n = len & 0x7f;
    if (n === 0 || n > 4) throw new Error(`unsupported BER length form 0x${len.toString(16)}`);
    if (pos + n > buf.length) return undefined;
    len = 0;
    for (let i = 0; i < n; i++) len = len * 256 + buf[pos + i]!;
    pos += n;
  }
  if (pos + len > buf.length) return undefined;
  return { element: { tag, value: buf.subarray(pos, pos + len) }, next: pos + len };
}

function children(value: Buffer): Element[] {
  const out: Element[] = [];
  let offset = 0;
  while (offset < value.length) {
    const read = readElement(value, offset);
    if (!read) throw new Error('truncated BER element');
    out.push(read.element);
    offset = read.next;
  }
  return out;
}

function toInt(value: Buffer): number {
  let n = 0;
  for (const b of value) n = n * 256 + b;
  return n;
}

/** A decoded server message: the operation's tag and what the probe reads from it. */
export interface LdapMessage {
  messageId: number;
  op: number;
  /** BindResponse / SearchResultDone. */
  resultCode?: number;
  diagnostic?: string;
  /** SearchResultEntry. */
  dn?: string;
  attributes?: Record<string, string[]>;
}

/** Every complete LDAPMessage at the start of `buf`, and how many bytes they used. */
export function decodeMessages(buf: Buffer): { messages: LdapMessage[]; used: number } {
  const messages: LdapMessage[] = [];
  let offset = 0;
  for (;;) {
    const read = readElement(buf, offset);
    if (!read) break;
    offset = read.next;
    if (read.element.tag !== TAG.sequence)
      throw new Error(`not an LDAPMessage (tag 0x${read.element.tag.toString(16)})`);
    const [id, op] = children(read.element.value);
    if (!id || !op) throw new Error('an LDAPMessage without an id or an operation');
    const message: LdapMessage = { messageId: toInt(id.value), op: op.tag };
    if (op.tag === TAG.bindResponse || op.tag === TAG.searchResultDone) {
      const [code, , diagnostic] = children(op.value);
      message.resultCode = toInt(code!.value);
      message.diagnostic = diagnostic?.value.toString('utf8') ?? '';
    } else if (op.tag === TAG.searchResultEntry) {
      const [dn, attrs] = children(op.value);
      message.dn = dn!.value.toString('utf8');
      message.attributes = {};
      for (const attr of children(attrs?.value ?? Buffer.alloc(0))) {
        const [type, vals] = children(attr.value);
        message.attributes[type!.value.toString('utf8')] = children(vals!.value).map((v) => v.value.toString('utf8'));
      }
    }
    messages.push(message);
  }
  return { messages, used: offset };
}

export const LDAP_OP = TAG;

// --- The probe -----------------------------------------------------------------------------

export interface LdapProbeResult {
  bindResultCode: number;
  bindDiagnostic: string;
  /** Present when the bind succeeded. */
  searchResultCode?: number;
  entries: Array<{ dn: string; attributes: Record<string, string[]> }>;
}

/**
 * Bind as `bindDn`, search `baseDn` for `(attribute=value)`, unbind. Resolves with what the
 * server answered (a failed bind is an answer, not an error); rejects on a connection or
 * protocol failure, or when the server does not finish within `timeoutMs`.
 */
export function ldapBindAndSearch(opts: {
  host: string;
  port: number;
  bindDn: string;
  password: string;
  baseDn: string;
  filter: { attribute: string; value: string };
  attributes?: string[];
  timeoutMs?: number;
}): Promise<LdapProbeResult> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: opts.host, port: opts.port });
    let buf = Buffer.alloc(0);
    const result: LdapProbeResult = { bindResultCode: -1, bindDiagnostic: '', entries: [] };
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (error) reject(error);
      else resolve(result);
    };
    const timer = setTimeout(
      () => finish(new Error(`LDAP ${opts.host}:${opts.port} did not answer within ${opts.timeoutMs ?? 15_000} ms`)),
      opts.timeoutMs ?? 15_000,
    );
    socket.on('error', (error) => finish(error));
    socket.on('close', () => finish(new Error('the LDAP server closed the connection before it answered')));
    socket.on('connect', () => socket.write(encodeBindRequest(1, opts.bindDn, opts.password)));
    socket.on('data', (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      let decoded: ReturnType<typeof decodeMessages>;
      try {
        decoded = decodeMessages(buf);
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      buf = buf.subarray(decoded.used);
      for (const m of decoded.messages) {
        if (m.op === TAG.bindResponse && m.messageId === 1) {
          result.bindResultCode = m.resultCode ?? -1;
          result.bindDiagnostic = m.diagnostic ?? '';
          if (result.bindResultCode !== 0) {
            finish();
            return;
          }
          socket.write(encodeSearchRequest(2, opts.baseDn, opts.filter, opts.attributes ?? ['cn']));
        } else if (m.op === TAG.searchResultEntry && m.messageId === 2) {
          result.entries.push({ dn: m.dn ?? '', attributes: m.attributes ?? {} });
        } else if (m.op === TAG.searchResultDone && m.messageId === 2) {
          result.searchResultCode = m.resultCode ?? -1;
          socket.write(encodeUnbindRequest(3));
          finish();
          return;
        }
      }
    });
  });
}
