/**
 * Christmas look for the Beverly web apps. Call initSeason() once from main.ts.
 *
 * Inside the window (season-window.js) it sets html[data-season="christmas"]
 * (styled by season.css), puts the Santa hat on the Beverly logos and favicon,
 * shows a greeting once per season, and adds a small button where each person
 * can switch the look, the snow and the music. Plain DOM, so every app shares it.
 * Outside the window it does nothing.
 */
import { isChristmasPeriod } from './season-window.js';
import './season.css';

const LOGOS = {
    'beverly-mark': new URL('./season/mark.png', import.meta.url).href,
    'beverly-mark-light': new URL('./season/mark-light.png', import.meta.url).href,
    'beverly-lockup': new URL('./season/lockup.png', import.meta.url).href,
    'beverly-lockup-light': new URL('./season/lockup-light.png', import.meta.url).href,
    'beverly-lockup-white': new URL('./season/lockup-white.png', import.meta.url).href,
};
const MUSIC_SRC = new URL('./season/christmas.mp3', import.meta.url).href;

const KEYS = { theme: 'beverly.season.theme', snow: 'beverly.season.snow' };
const LOGO_PATTERN = /\/brand\/(beverly-(?:mark|lockup)(?:-light|-white)?)\.png(?:\?.*)?$/;

function read(key) {
    try { return localStorage.getItem(key); } catch { return null; }
}
function write(key, value) {
    try { localStorage.setItem(key, value); } catch { /* storage blocked: holds for this visit */ }
}

let observer;
let audio;

function dressImage(img) {
    const match = LOGO_PATTERN.exec(img.getAttribute('src') || '');
    if (!match || !LOGOS[match[1]]) return;
    img.dataset.seasonSrc = img.getAttribute('src');
    img.setAttribute('src', LOGOS[match[1]]);
}

function dressWithin(node) {
    if (!(node instanceof Element)) return;
    if (node instanceof HTMLImageElement) dressImage(node);
    node.querySelectorAll('img').forEach(dressImage);
}

function setFavicon(on) {
    document.querySelectorAll("link[rel='icon']").forEach((link) => {
        link.dataset.seasonHref ??= link.getAttribute('href') || '';
        link.setAttribute('href', on ? LOGOS['beverly-mark'] : link.dataset.seasonHref);
    });
}

function apply(on) {
    const root = document.documentElement;
    observer?.disconnect();
    observer = undefined;
    if (on) {
        root.dataset.season = 'christmas';
        root.dataset.seasonSnow = read(KEYS.snow) === 'off' ? 'off' : 'on';
        dressWithin(document.body);
        // Vue renders and re-renders logos after this runs, so keep watching.
        observer = new MutationObserver((records) => {
            for (const record of records) {
                if (record.type === 'attributes') dressWithin(record.target);
                else record.addedNodes.forEach(dressWithin);
            }
        });
        observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['src'] });
    } else {
        delete root.dataset.season;
        delete root.dataset.seasonSnow;
        document.querySelectorAll('img[data-season-src]').forEach((img) => {
            img.setAttribute('src', img.dataset.seasonSrc);
            delete img.dataset.seasonSrc;
        });
        audio?.pause();
    }
    setFavicon(on);
}

function element(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
}

function switchRow(label, testId, checked, onChange) {
    const input = element('input', { type: 'checkbox', checked });
    input.setAttribute('role', 'switch');
    input.dataset.testid = testId;
    input.addEventListener('change', () => onChange(input.checked));
    return element('label', { className: 'season-row' }, element('span', { textContent: label }), input);
}

function buildControls() {
    const button = element('button', { type: 'button', className: 'season-button', textContent: '🎄' });
    button.setAttribute('aria-label', 'Christmas settings');
    button.setAttribute('aria-expanded', 'false');
    button.dataset.testid = 'season-settings';

    const themeOn = read(KEYS.theme) !== 'off';
    // Music is never saved as "on": it only starts from a click, never on page load.
    const music = switchRow('Christmas music', 'season-music', false, (on) => {
        if (!on) { audio?.pause(); return; }
        if (!audio) {
            audio = new Audio(MUSIC_SRC);
            audio.loop = true;
            audio.volume = 0.35;
        }
        audio.play().catch(() => { music.querySelector('input').checked = false; });
    });
    const panel = element('div', { className: 'season-panel', hidden: true },
        switchRow('Christmas theme', 'season-theme', themeOn, (on) => {
            write(KEYS.theme, on ? 'on' : 'off');
            if (!on) music.querySelector('input').checked = false;
            apply(on);
        }),
        switchRow('Snowflakes', 'season-snow', read(KEYS.snow) !== 'off', (on) => {
            write(KEYS.snow, on ? 'on' : 'off');
            if (document.documentElement.dataset.season) document.documentElement.dataset.seasonSnow = on ? 'on' : 'off';
        }),
        music,
    );

    const setOpen = (open) => {
        panel.hidden = !open;
        button.setAttribute('aria-expanded', String(open));
    };
    const wrap = element('div', { className: 'season-controls' }, panel, button);
    button.addEventListener('click', () => setOpen(panel.hidden));
    document.addEventListener('click', (event) => { if (!wrap.contains(event.target)) setOpen(false); });
    document.addEventListener('keydown', (event) => { if (event.key === 'Escape') setOpen(false); });
    document.body.append(wrap);
}

function greetOnce() {
    const now = new Date();
    const key = `beverly.season.greeted.${now.getMonth() === 0 ? now.getFullYear() - 1 : now.getFullYear()}`;
    if (read(key)) return;
    write(key, '1');
    const toast = element('div', { className: 'season-greeting', textContent: '❄ Season’s greetings from Beverly' });
    toast.setAttribute('role', 'status');
    document.body.append(toast);
    setTimeout(() => toast.remove(), 7000);
}

/** @param {{ override?: string }} [options] "off" disables it, "christmas" forces it on. */
export function initSeason({ override } = {}) {
    if (typeof document === 'undefined' || !isChristmasPeriod(new Date(), override)) return;
    const on = read(KEYS.theme) !== 'off';
    apply(on);
    buildControls();
    if (on) greetOnce();
}
