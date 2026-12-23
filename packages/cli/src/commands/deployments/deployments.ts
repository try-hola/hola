import { HolaSdk } from '@hola/sdk';
import { API, STABLE_CHANNEL } from '@hola/shared';
import type { GetDeploymentsResponse } from '@hola/shared';

import { isUnauthorizedError } from '../../lib/deploy-flow';
import { streamSSE } from '../../lib/sse';
import { maybeNotifyUpdate } from '../../lib/update-notice';
import { signatureCell } from '../../lib/signature-text';
import { waitingOnLine } from '../../lib/waiting-on-text';
import { updateFixMarker } from '../../lib/supersession-text';
import { redactForDisplay } from '../../lib/redact';
import { connectionHint } from '../../lib/saved-credentials';

export interface DeploymentsListOptions {
  status?: string;
  json?: boolean;
}

/** List deployments (GET /api/deployments). */
export async function runDeploymentsList(opts: DeploymentsListOptions, injected?: { sdk?: HolaSdk }): Promise<void> {
  const sdk = injected?.sdk ?? new HolaSdk();
  try {
    const res = (await sdk.deployments.list({
      ...(opts.status ? { status: opts.status as GetDeploymentsResponse['items'][number]['status'] } : {}),
      limit: 100,
    })) as GetDeploymentsResponse;

    if (opts.json) {
      console.log(JSON.stringify(res, null, 2));
      return;
    }
    if (!res.items.length) {
      console.log('No deployments.');
      await maybeNotifyUpdate(sdk, opts);
      return;
    }
    const idWidth = Math.max(2, ...res.items.map((d) => d.id.length));
    // #428: ` [<channel>]` suffix for a non-stable row widens the name column
    // it's padded against, so the rest of the table stays aligned.
    const nameCell = (d: GetDeploymentsResponse['items'][number]) =>
      d.channel && d.channel !== STABLE_CHANNEL ? `${d.name} [${d.channel}]` : d.name;
    const nameWidth = Math.max(4, ...res.items.map((d) => nameCell(d).length));
    for (const d of res.items) {
      const url = d.url ? `  ${d.url}` : '';
      // Spec 013: bundle signature verdict of the active release.
      const trust = `  ${signatureCell(d.signature).padEnd(10)}`;
      console.log(`${d.id.padEnd(idWidth)}  ${nameCell(d).padEnd(nameWidth)}  ${d.status.padEnd(10)}${trust}${url}`);
      // #774: indented under its row so the table's columns stay aligned.
      if (d.waitingOn) console.log(`${' '.repeat(idWidth + 2)}${waitingOnLine(d.waitingOn)}`);
      // Spec 024 rule 3: the last update check found the update fixes a waived vulnerability.
      const fix = updateFixMarker(d.updateFixNotice);
      if (fix && d.updateFixNotice) {
        console.log(`${' '.repeat(idWidth + 2)}update ${d.updateFixNotice.fixedVersion}: ${fix} ('hola show ${d.id}')`);
      }
    }
    console.log(`\n${res.total} deployment(s).`);
    await maybeNotifyUpdate(sdk, opts);
  } catch (err) {
    reportListError(err);
  }
}

export interface DeploymentLogsOptions {
  json?: boolean;
  follow?: boolean;
}

/** A streamer matching `streamSSE`, injectable for tests. */
type Streamer = typeof streamSSE;

/** Print recent logs for a deployment, or live-tail them with `--follow`. */
export async function runDeploymentLogs(
  deploymentId: string,
  opts: DeploymentLogsOptions,
  injected?: { sdk?: HolaSdk; stream?: Streamer },
): Promise<void> {
  if (opts.follow) {
    return followDeploymentLogs(deploymentId, injected?.stream ?? streamSSE);
  }
  const sdk = injected?.sdk ?? new HolaSdk();
  try {
    const res = (await sdk.deployments.logs(deploymentId)) as
      | {
          items?: Array<{ timestamp?: string; message?: string }>;
          /** Pre-#618 CLIs read this name, which the server never sent. */
          entries?: Array<{ timestamp?: string; message?: string }>;
          containers?: 'none' | 'present';
          lastJobError?: { jobId: string; type?: string; error: string; at?: string };
        }
      | undefined
      | null;
    if (opts.json) {
      // The job error is redacted here as in text mode (FR-016); container
      // lines are the app's own output and pass through in both modes.
      const out = res?.lastJobError
        ? { ...res, lastJobError: { ...res.lastJobError, error: redactForDisplay(res.lastJobError.error) } }
        : res;
      console.log(JSON.stringify(out ?? {}, null, 2));
      return;
    }
    // SDK's parseJson returns undefined when the server responded 2xx with a
    // non-JSON body (e.g. an upstream proxy returned a cached empty 204, or the
    // server returned no body). Rather than crash evaluating `res.items`,
    // fall back to "No logs." — same UX as an empty but well-formed response.
    if (!res || typeof res !== 'object') {
      console.log('No logs.');
      await maybeNotifyUpdate(sdk, opts);
      return;
    }
    // The server's GetLogsResponse field is `items`; this used to read
    // `entries`, so a running deployment printed "No logs." (#618).
    const entries = res.items ?? res.entries ?? [];
    for (const e of entries) {
      console.log(`${e.timestamp ? `${e.timestamp} ` : ''}${e.message ?? ''}`);
    }
    if (res.containers === 'none' || !entries.length) {
      const job = res.lastJobError;
      if (res.containers === 'none') {
        console.log(
          job
            ? `No containers exist for ${deploymentId} yet.`
            : `No containers exist for ${deploymentId} yet and no failed job is recorded.`,
        );
      } else if (!entries.length) {
        console.log('No logs.');
      }
      if (job) {
        console.log(`Last job ${job.jobId}${job.type ? ` (${job.type})` : ''} failed: ${redactForDisplay(job.error)}`);
      }
    }
    await maybeNotifyUpdate(sdk, opts);
  } catch (err) {
    reportListError(err);
  }
}

/** Live-tail a deployment's logs over SSE until Ctrl-C. */
async function followDeploymentLogs(deploymentId: string, stream: Streamer): Promise<void> {
  const base = process.env.HOLA_API_URL || 'http://localhost:3001';
  const token = process.env.HOLA_TOKEN;
  const controller = new AbortController();
  const onSigint = () => controller.abort();
  process.once('SIGINT', onSigint);
  try {
    await stream(
      `${base}${API.deployments.logsStream(deploymentId)}`,
      { headers: token ? { Authorization: `Bearer ${token}` } : undefined, signal: controller.signal },
      (msg) => {
        try {
          const evt = JSON.parse(msg.data) as { data?: { message?: string; timestamp?: string } };
          const d = evt?.data;
          if (d?.message) console.log(`${d.timestamp ? `${d.timestamp} ` : ''}${d.message}`);
        } catch {
          // ignore non-JSON frames (heartbeats)
        }
      },
    );
  } catch (err) {
    if (!controller.signal.aborted) reportListError(err);
  } finally {
    process.removeListener('SIGINT', onSigint);
  }
}

function reportListError(err: unknown): void {
  const msg = err instanceof Error ? err.message : String(err);
  console.error(`Failed: ${msg}`);
  if (isUnauthorizedError(err)) console.error('Hint: set HOLA_TOKEN to your admin API key.');
  if (/fetch failed|ECONNREFUSED|network|connect/i.test(msg)) console.error(connectionHint());
  process.exitCode = 1;
}
