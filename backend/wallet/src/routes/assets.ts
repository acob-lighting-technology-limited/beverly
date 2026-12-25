/**
 * Static asset serving.
 *   GET /assets/beverly-logo.png — legacy Beverly B mark (kept for previously sent emails).
 *   GET /assets/beverly-lockup.png — official full Beverly wordmark lockup for transactional
 *   and announcement emails (email clients need an absolute, publicly reachable URL).
 */
import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const LOGO_PATH = path.resolve(here, '..', 'emails', 'assets', 'beverly-logo.png');
const LOCKUP_PATH = path.resolve(here, '..', 'emails', 'assets', 'beverly-lockup.png');
let cachedLogo: Buffer | null = null;
let cachedLockup: Buffer | null = null;

function sendPng(reply: FastifyReply, buffer: Buffer) {
    reply.header('Content-Type', 'image/png');
    reply.header('Cache-Control', 'public, max-age=31536000, immutable');
    // Helmet's default same-origin CORP would block this from loading in any
    // cross-origin context (email preview panes, mail client webviews, etc.) —
    // this asset is specifically meant to be embedded anywhere.
    reply.header('Cross-Origin-Resource-Policy', 'cross-origin');
    return reply.send(buffer);
}

const route: FastifyPluginAsync = async (fastify) => {
    fastify.get('/assets/beverly-logo.png', async (_req, reply) => {
        if (!cachedLogo) cachedLogo = fs.readFileSync(LOGO_PATH);
        return sendPng(reply, cachedLogo);
    });

    fastify.get('/assets/beverly-lockup.png', async (_req, reply) => {
        if (!cachedLockup) cachedLockup = fs.readFileSync(LOCKUP_PATH);
        return sendPng(reply, cachedLockup);
    });
};

export default route;
