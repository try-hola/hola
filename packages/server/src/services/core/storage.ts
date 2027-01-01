/**
 * Storage Service - Phase 1
 *
 * Provides safe file system operations with atomic writes and directory management.
 * Handles the ~/.hola directory structure and provides safe file operations.
 */

import { promises as fs, constants as fsConstants } from 'fs';
import { join, dirname, isAbsolute, resolve, relative, sep } from 'path';
import { tmpdir } from 'os';
import { randomUUID } from 'crypto';
import { getLogger } from '../../lib/logger';
import { getHolaDataDir } from '../../config/paths';
import type { HealthCheckable, ServiceHealth } from './types';

export interface StorageConfig {
  holaDir: string;
  tempDir: string;
  atomicWrites: boolean;
  createDirs: boolean;
}

export interface FileMetadata {
  path: string;
  size: number;
  modified: Date;
  created: Date;
  isDirectory: boolean;
}

export interface StorageService extends HealthCheckable {
  // Directory operations
  // `mode` (e.g. 0o700) restricts permissions for directories holding secrets.
  // Like `writeFile`'s, it is re-asserted on an existing directory — `mkdir`'s
  // own `mode` applies only to directories it actually creates.
  ensureDir(path: string, mode?: number): Promise<void>;
  listDir(path: string): Promise<string[]>;
  deleteDir(path: string, recursive?: boolean): Promise<void>;

  // File operations
  // `mode` (e.g. 0o600) restricts permissions for files holding secrets.
  writeFile(path: string, content: string | Buffer, mode?: number): Promise<void>;
  /**
   * Write `relPath` under the absolute directory `root` without following a
   * symbolic link anywhere below `root`. For files the server writes into a
   * directory an app's containers can also write (an app data root): each
   * directory component is `lstat`'d and created when missing, and the write
   * is REFUSED when one is a symbolic link or not a directory. The file lands
   * by an atomic rename, which replaces (never follows) a link at the final
   * name. `root` itself may be a link. `relPath` must be relative with no `..`.
   */
  writeFileInside(root: string, relPath: string, content: string | Buffer, mode?: number): Promise<void>;
  /** Append to a file (creating it + parent dirs if needed). Use for append-only
   *  files like logs, where rewriting the whole file would be O(size) and racy. */
  appendFile(path: string, content: string | Buffer): Promise<void>;
  readFile(path: string): Promise<Buffer>;
  readFileAsString(path: string, encoding?: BufferEncoding): Promise<string>;
  deleteFile(path: string): Promise<void>;
  fileExists(path: string): Promise<boolean>;
  getMetadata(path: string): Promise<FileMetadata>;

  // Utility operations
  resolveHolaPath(...segments: string[]): string;
  resolveTempPath(filename?: string): string;
  initialize(): Promise<void>;
}

/**
 * Real storage service implementation
 */
export class RealStorageService implements StorageService {
  private logger = getLogger().child({ service: 'StorageService' });
  private config: StorageConfig;
  private initialized = false;

  constructor(config?: Partial<StorageConfig>) {
    this.config = {
      holaDir: getHolaDataDir(),
      tempDir: tmpdir(),
      atomicWrites: true,
      createDirs: true,
      ...config,
    };
  }

  async initialize(): Promise<void> {
    if (this.initialized) {
      return;
    }

    this.logger.info('Initializing storage service', {
      holaDir: this.config.holaDir,
      tempDir: this.config.tempDir,
    });

    try {
      // Create base directories
      await this.ensureDir(this.config.holaDir);
      await this.ensureDir(join(this.config.holaDir, 'config'));
      await this.ensureDir(join(this.config.holaDir, 'logs'));
      await this.ensureDir(join(this.config.holaDir, 'data'));
      await this.ensureDir(join(this.config.holaDir, 'backups'));
      await this.ensureDir(join(this.config.holaDir, 'temp'));

      this.initialized = true;
      this.logger.info('Storage service initialized successfully');
    } catch (error) {
      this.logger.error('Failed to initialize storage service', error as Error);
      throw error;
    }
  }

  async healthCheck(): Promise<ServiceHealth> {
    try {
      if (!this.initialized) {
        await this.initialize();
      }

      // Test write operations
      const testPath = this.resolveTempPath('health-check.txt');
      const testContent = `health-check-${Date.now()}`;

      await this.writeFile(testPath, testContent);
      const readBack = await this.readFileAsString(testPath);
      await this.deleteFile(testPath);

      if (readBack !== testContent) {
        throw new Error('File content mismatch during health check');
      }

      return {
        healthy: true,
        lastCheck: new Date(),
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      this.logger.error('Storage health check failed', error as Error);

      return {
        healthy: false,
        lastCheck: new Date(),
        error: errorMessage,
      };
    }
  }

  // Directory operations
  async ensureDir(path: string, mode?: number): Promise<void> {
    path = this.resolveStoragePath(path);

    try {
      await fs.mkdir(path, mode !== undefined ? { recursive: true, mode } : { recursive: true });
      // `mkdir`'s `mode` is applied only to directories it creates, and is
      // masked by the process umask even then. Re-assert explicitly so an
      // already-existing (or umask-widened) directory still ends up restricted
      // — the same reason `writeFile` chmods after its atomic rename.
      if (mode !== undefined) {
        await fs.chmod(path, mode);
      }
      this.logger.debug('Directory ensured', { path, mode });
    } catch (error) {
      this.logger.error('Failed to ensure directory', error as Error, { path });
      throw new Error(`Failed to create directory ${path}: ${error}`, { cause: error });
    }
  }

  async listDir(path: string): Promise<string[]> {
    path = this.resolveStoragePath(path);

    try {
      const items = await fs.readdir(path);
      this.logger.debug('Directory listed', { path, count: items.length });
      return items;
    } catch (error) {
      this.logger.error('Failed to list directory', error as Error, { path });
      throw new Error(`Failed to list directory ${path}: ${error}`, { cause: error });
    }
  }

  async deleteDir(path: string, recursive = false): Promise<void> {
    path = this.resolveStoragePath(path);

    try {
      if (recursive) {
        await fs.rm(path, { recursive: true });
      } else {
        await fs.rmdir(path);
      }
      this.logger.info('Directory deleted', { path, recursive });
    } catch (error) {
      this.logger.error('Failed to delete directory', error as Error, { path, recursive });
      throw new Error(`Failed to delete directory ${path}: ${error}`, { cause: error });
    }
  }

  // File operations
  async writeFile(path: string, content: string | Buffer, mode?: number): Promise<void> {
    path = this.resolveStoragePath(path);

    try {
      if (this.config.createDirs) {
        await this.ensureDir(dirname(path));
      }

      if (this.config.atomicWrites) {
        await this.writeFileAtomic(path, content, mode);
      } else {
        await fs.writeFile(path, content, mode !== undefined ? { mode } : undefined);
      }

      // Atomic writes set the mode on the temp file before rename; for the
      // non-atomic path the option above covers it. Re-assert for existing files
      // (writeFile's mode is ignored when the file already exists).
      if (mode !== undefined) {
        await fs.chmod(path, mode);
      }

      this.logger.debug('File written', {
        path,
        size: Buffer.isBuffer(content) ? content.length : content.length,
        atomic: this.config.atomicWrites,
      });
    } catch (error) {
      this.logger.error('Failed to write file', error as Error, { path });
      throw new Error(`Failed to write file ${path}: ${error}`, { cause: error });
    }
  }

  async writeFileInside(root: string, relPath: string, content: string | Buffer, mode?: number): Promise<void> {
    const segments = relPath.split('/').filter((s) => s !== '' && s !== '.');
    const name = segments.pop();
    if (!isAbsolute(root) || isAbsolute(relPath) || !name || [...segments, name].includes('..')) {
      throw new Error(`Refusing to write '${relPath}' under '${root}': the path must be relative and stay inside it`);
    }

    await fs.mkdir(root, { recursive: true });
    const realRoot = await fs.realpath(root);
    let dir = resolve(root);
    let realDir = realRoot;
    for (const segment of segments) {
      dir = join(dir, segment);
      realDir = join(realDir, segment);
      await this.assertRealDirectory(dir, relPath, root, true);
    }

    const target = join(dir, name);
    const tempPath = join(dir, `.${name}.tmp.${randomUUID()}`);
    // O_EXCL + O_NOFOLLOW: a fresh file, never a link planted at the temp name.
    const handle = await fs.open(
      tempPath,
      fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW,
      mode ?? 0o666,
    );
    try {
      try {
        await handle.writeFile(content);
        if (mode !== undefined) await handle.chmod(mode);
      } finally {
        await handle.close();
      }
      // The directory chain may have been swapped while the file was written:
      // land the file only if it still resolves to where it was checked.
      for (let i = 0, d = resolve(root); i < segments.length; i++) {
        d = join(d, segments[i]);
        await this.assertRealDirectory(d, relPath, root, false);
      }
      if ((await fs.realpath(dir)) !== realDir) {
        throw new Error(`Refusing to write '${relPath}' under '${root}': '${dir}' moved while it was written`);
      }
      await fs.rename(tempPath, target);
    } catch (error) {
      await fs.unlink(tempPath).catch(() => undefined);
      this.logger.error('Failed to write file', error as Error, { path: target });
      throw new Error(`Failed to write file ${target}: ${error}`, { cause: error });
    }
    this.logger.debug('File written', { path: target, size: content.length });
  }

  /** `lstat` one directory component for `writeFileInside`; create it when missing and `create` is set. */
  private async assertRealDirectory(dir: string, relPath: string, root: string, create: boolean): Promise<void> {
    let info;
    try {
      info = await fs.lstat(dir);
    } catch (error) {
      if (!create || (error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error;
      try {
        await fs.mkdir(dir);
      } catch (mkdirError) {
        if ((mkdirError as NodeJS.ErrnoException)?.code !== 'EEXIST') throw mkdirError;
      }
      info = await fs.lstat(dir);
    }
    if (info.isSymbolicLink()) {
      throw new Error(`Refusing to write '${relPath}' under '${root}': '${dir}' is a symbolic link`);
    }
    if (!info.isDirectory()) {
      throw new Error(`Refusing to write '${relPath}' under '${root}': '${dir}' is not a directory`);
    }
  }

  async appendFile(path: string, content: string | Buffer): Promise<void> {
    path = this.resolveStoragePath(path);

    try {
      if (this.config.createDirs) {
        await this.ensureDir(dirname(path));
      }
      await fs.appendFile(path, content);
      this.logger.debug('File appended', { path });
    } catch (error) {
      this.logger.error('Failed to append file', error as Error, { path });
      throw new Error(`Failed to append file ${path}: ${error}`, { cause: error });
    }
  }

  private async writeFileAtomic(path: string, content: string | Buffer, mode?: number): Promise<void> {
    const tempPath = `${path}.tmp.${randomUUID()}`;

    try {
      await fs.writeFile(tempPath, content, mode !== undefined ? { mode } : undefined);
      await fs.rename(tempPath, path);
    } catch (error) {
      // Clean up temp file on failure
      try {
        await fs.unlink(tempPath);
      } catch {
        // Ignore cleanup errors
      }
      throw error;
    }
  }

  async readFile(path: string): Promise<Buffer> {
    path = this.resolveStoragePath(path);

    try {
      const content = await fs.readFile(path);
      this.logger.debug('File read', { path, size: content.length });
      return content;
    } catch (error) {
      this.logger.error('Failed to read file', error as Error, { path });
      throw new Error(`Failed to read file ${path}: ${error}`, { cause: error });
    }
  }

  async readFileAsString(path: string, encoding: BufferEncoding = 'utf8'): Promise<string> {
    const buffer = await this.readFile(path);
    return buffer.toString(encoding);
  }

  async deleteFile(path: string): Promise<void> {
    path = this.resolveStoragePath(path);

    try {
      await fs.unlink(path);
      this.logger.debug('File deleted', { path });
    } catch (error) {
      this.logger.error('Failed to delete file', error as Error, { path });
      throw new Error(`Failed to delete file ${path}: ${error}`, { cause: error });
    }
  }

  async fileExists(path: string): Promise<boolean> {
    path = this.resolveStoragePath(path);

    try {
      await fs.access(path);
      return true;
    } catch {
      return false;
    }
  }

  async getMetadata(path: string): Promise<FileMetadata> {
    path = this.resolveStoragePath(path);

    try {
      const stats = await fs.stat(path);
      return {
        path,
        size: stats.size,
        modified: stats.mtime,
        created: stats.ctime,
        isDirectory: stats.isDirectory(),
      };
    } catch (error) {
      this.logger.error('Failed to get file metadata', error as Error, { path });
      throw new Error(`Failed to get metadata for ${path}: ${error}`, { cause: error });
    }
  }

  // Utility operations
  private resolveStoragePath(path: string): string {
    // Absolute paths are deliberate (e.g. the apps bind root, which lives outside
    // the hola data dir) and pass through. Relative paths resolve under the data
    // root and MUST stay inside it: reject any that climb out via '..' so an
    // untrusted component (e.g. an uploaded file name) can't write outside it.
    if (isAbsolute(path)) return path;
    const base = resolve(this.config.holaDir);
    const resolved = resolve(base, path);
    const rel = relative(base, resolved);
    if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
      throw new Error(`Path '${path}' escapes the storage root`);
    }
    return resolved;
  }

  resolveHolaPath(...segments: string[]): string {
    return join(this.config.holaDir, ...segments);
  }

  resolveTempPath(filename?: string): string {
    const tempFilename = filename || `temp-${randomUUID()}`;
    return join(this.config.holaDir, 'temp', tempFilename);
  }
}

/**
 * Mock storage service for testing/fallback
 */
export class MockStorageService implements StorageService {
  private logger = getLogger().child({ service: 'MockStorageService' });
  private files = new Map<string, Buffer>();
  private dirs = new Set<string>();

  async initialize(): Promise<void> {
    this.logger.info('Mock storage service initialized');
  }

  async healthCheck(): Promise<ServiceHealth> {
    return {
      healthy: true,
      lastCheck: new Date(),
    };
  }

  async ensureDir(path: string, mode?: number): Promise<void> {
    this.dirs.add(path);
    // The mode is logged, not retained — the Mock has no filesystem to hold it.
    // Any test asserting a directory or file mode must use `RealStorageService`
    // over a real temp dir (see #475).
    this.logger.debug('Mock directory ensured', { path, mode });
  }

  async listDir(path: string): Promise<string[]> {
    const items: string[] = [];
    for (const dir of this.dirs) {
      if (dir.startsWith(path + '/')) {
        const relativePath = dir.substring(path.length + 1);
        const segments = relativePath.split('/');
        if (segments.length === 1) {
          items.push(segments[0]);
        }
      }
    }
    for (const [filePath] of this.files) {
      if (filePath.startsWith(path + '/')) {
        const relativePath = filePath.substring(path.length + 1);
        const segments = relativePath.split('/');
        if (segments.length === 1) {
          items.push(segments[0]);
        }
      }
    }
    return [...new Set(items)];
  }

  async deleteDir(path: string, recursive = false): Promise<void> {
    // Mock implementation
    this.logger.debug('Mock directory deleted', { path, recursive });
  }

  async writeFile(path: string, content: string | Buffer, mode?: number): Promise<void> {
    const buffer = Buffer.isBuffer(content) ? content : Buffer.from(content);
    this.files.set(path, buffer);
    this.logger.debug('Mock file written', { path, size: buffer.length, mode });
  }

  async writeFileInside(root: string, relPath: string, content: string | Buffer, mode?: number): Promise<void> {
    if (relPath.split('/').includes('..')) throw new Error(`Refusing to write '${relPath}' under '${root}'`);
    await this.writeFile(`${root.replace(/\/+$/, '')}/${relPath.replace(/^\/+/, '')}`, content, mode);
  }

  async appendFile(path: string, content: string | Buffer): Promise<void> {
    const buffer = Buffer.isBuffer(content) ? content : Buffer.from(content);
    const existing = this.files.get(path);
    this.files.set(path, existing ? Buffer.concat([existing, buffer]) : buffer);
  }

  async readFile(path: string): Promise<Buffer> {
    const content = this.files.get(path);
    if (!content) {
      throw new Error(`File not found: ${path}`);
    }
    return content;
  }

  async readFileAsString(path: string, encoding: BufferEncoding = 'utf8'): Promise<string> {
    const buffer = await this.readFile(path);
    return buffer.toString(encoding);
  }

  async deleteFile(path: string): Promise<void> {
    this.files.delete(path);
    this.logger.debug('Mock file deleted', { path });
  }

  async fileExists(path: string): Promise<boolean> {
    return this.files.has(path);
  }

  async getMetadata(path: string): Promise<FileMetadata> {
    const content = this.files.get(path);
    if (!content) {
      throw new Error(`File not found: ${path}`);
    }

    const now = new Date();
    return {
      path,
      size: content.length,
      modified: now,
      created: now,
      isDirectory: false,
    };
  }

  resolveHolaPath(...segments: string[]): string {
    return join('/mock/.hola', ...segments);
  }

  resolveTempPath(filename?: string): string {
    return join('/mock/.hola/temp', filename || `temp-${randomUUID()}`);
  }
}
