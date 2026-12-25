import { describe, expect, it } from 'vitest';
import { adminAnnouncementEmail, staffInvitationEmail } from '../templates.js';

describe('admin announcement email', () => {
    it('embeds the full Beverly lockup logo with dark-mode support', () => {
        const email = adminAnnouncementEmail({
            name: 'Beverly User',
            title: 'Service update',
            body: 'Everything is ready.',
        });

        expect(email.html).toContain('src="cid:beverly-lockup"');
        expect(email.html).toContain('name="color-scheme" content="light dark"');
        expect(email.html).toContain('@media (prefers-color-scheme: dark)');
        expect(email.html).toContain('class="beverly-logo-shell"');
        expect(email.html).toContain('background:#ffffff;border-radius:12px;');
        expect(email.html).toContain('width="125" height="44" alt="Beverly"');
    });

    it('supports all four announcement email styles', () => {
        const celebration = adminAnnouncementEmail({
            name: 'Ada',
            title: 'Merry Christmas',
            body: 'Warm wishes.',
            style: 'celebration',
        });
        expect(celebration.html).toContain('beverly-celebration-head');
        expect(celebration.html).toContain('Special Message');

        const editorial = adminAnnouncementEmail({
            name: 'Ada',
            title: 'Year in Review',
            body: 'Thank you.',
            style: 'editorial',
        });
        expect(editorial.html).toContain('#FAF7F2');
        expect(editorial.html).toContain('Georgia');

        const bulletin = adminAnnouncementEmail({
            name: 'Ada',
            title: 'Scheduled Maintenance',
            body: 'Brief window tonight.',
            style: 'bulletin',
        });
        expect(bulletin.html).toContain('beverly-bulletin-head');
        expect(bulletin.html).toContain('Official Notice');
    });

    it('places inline images at top or bottom and rejects unsafe image URLs', () => {
        const top = adminAnnouncementEmail({
            name: 'Ada',
            title: 'Holiday Banner',
            body: 'Happy holidays!',
            inlineImage: { src: 'cid:announcement-attachment', alt: 'Christmas Banner', placement: 'top' },
        });
        expect(top.html.indexOf('cid:announcement-attachment')).toBeGreaterThan(-1);
        expect(top.html.indexOf('cid:announcement-attachment')).toBeLessThan(top.html.indexOf('Hi Ada,'));

        const bottom = adminAnnouncementEmail({
            name: 'Ada',
            title: 'Holiday Banner',
            body: 'Happy holidays!',
            inlineImage: { src: 'cid:announcement-attachment', alt: 'Christmas Banner', placement: 'bottom' },
        });
        expect(bottom.html.indexOf('cid:announcement-attachment')).toBeGreaterThan(bottom.html.indexOf('Happy holidays!'));
        expect(bottom.html.indexOf('cid:announcement-attachment')).toBeLessThan(bottom.html.indexOf('The Beverly Team'));

        const unsafe = adminAnnouncementEmail({
            name: 'Ada',
            title: 'Test',
            body: 'Hello.',
            inlineImage: { src: 'https://evil.example/track.png', alt: 'Bad', placement: 'top' },
        });
        expect(unsafe.html).not.toContain('evil.example');
    });

    it('preserves paragraphs and formats numbered instructions', () => {
        const email = adminAnnouncementEmail({
            name: 'Beverly User',
            title: 'Welcome',
            body: 'Your account is ready.\n\nGet started today:\n1. Complete your profile\n2. Explore available services\n3. Contact support',
        });

        expect(email.html).toContain('<p style="margin:0 0 18px;">Your account is ready.</p>');
        expect(email.html).toContain('<ol');
        expect(email.html).toContain('<li style="margin:0 0 8px;">Complete your profile</li>');
        expect(email.text).toContain('1. Complete your profile\n2. Explore available services');
    });

    it('removes repeated Beverly sign-offs', () => {
        const email = adminAnnouncementEmail({
            name: 'Beverly User',
            title: 'Welcome',
            body: 'Thanks for joining. Warm regards, The Beverly Team',
        });

        expect(email.html.match(/The Beverly Team/g)).toHaveLength(1);
        expect(email.text.match(/The Beverly Team/g)).toHaveLength(1);
        expect(email.html).not.toContain('Warm regards');
    });

    it('escapes untrusted announcement content', () => {
        const email = adminAnnouncementEmail({
            name: '<Admin>',
            title: '<script>alert(1)</script>',
            body: '<img src=x onerror=alert(1)>',
        });

        expect(email.html).not.toContain('<script>');
        expect(email.html).not.toContain('<img src=x');
        expect(email.html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    });
});

describe('staff invitation email', () => {
    it('includes branded HTML, exact sign-in identity, and the secure setup link', () => {
        const email = staffInvitationEmail({
            fullName: 'Ada Okonkwo',
            loginEmail: 'ada@acoblighting.com',
            roleLabel: 'Operations Manager',
            setupUrl: 'https://example.com/setup-account',
        });

        expect(email.html).toContain('src="cid:beverly-lockup"');
        expect(email.html).toContain('https://example.com/setup-account');
        expect(email.html).toContain('Set up account');
        expect(email.html).toContain('ada@acoblighting.com');
        expect(email.text).toContain('https://example.com/setup-account');
        expect(email.text).not.toContain('Temporary password');
    });

    it('lists the portals the invitee can sign in to, and escapes them', () => {
        const email = staffInvitationEmail({
            fullName: 'Ada Okonkwo', loginEmail: 'ada@acoblighting.com', roleLabel: 'Account', setupUrl: 'https://example.com/setup-account',
            portalLabels: ['Beverly CRM', 'Beverly <PUE>'],
        });
        expect(email.html).toContain('You can sign in to:');
        expect(email.html).toContain('Beverly CRM, Beverly &lt;PUE&gt;');
        expect(email.text).toContain('You can sign in to: Beverly CRM, Beverly <PUE>');
    });

    it('omits the portal line when none are given', () => {
        const email = staffInvitationEmail({ fullName: 'Ada', loginEmail: 'ada@acoblighting.com', roleLabel: 'Account', setupUrl: 'https://example.com/s' });
        expect(email.html).not.toContain('You can sign in to:');
        expect(email.text).not.toContain('You can sign in to:');
    });
});
