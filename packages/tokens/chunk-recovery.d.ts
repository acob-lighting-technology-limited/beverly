import type { Router } from 'vue-router';

export declare const CHUNK_LOAD_FAILED_EVENT: string;
export declare const CHUNK_REFRESH_MESSAGE: string;
export declare function isChunkLoadError(error: unknown): boolean;
export declare function installChunkRecovery(
    router: Pick<Router, 'onError' | 'afterEach'>,
    options?: { base?: string },
): void;
export declare function retryChunkLoad(href: string, base?: string): Promise<void>;
