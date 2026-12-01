import {
  AWAAZ_SERVER_URL,
  DEFAULT_SETTINGS,
  requiresApiKey,
  usesProxy,
} from '../src/data/AgentConfig';
import { loadSettings, saveSettings } from '../src/data/settingsStore';
import { storage } from '../src/data/storage';

/**
 * Settings that survive an upgrade.
 *
 * `loadSettings` merges what is on disk over the defaults, which is what makes adding a
 * field safe. The server URL is the one field that must go the other way: it is compiled
 * in, no screen can edit it, so a value saved by an older build must never win. Getting
 * that backwards would mean a moved server kept being called from a phone with no way to
 * correct it.
 */

beforeEach(() => {
  storage.clearAll();
});

describe('the compiled-in server URL', () => {
  it('overrides whatever an older build saved', () => {
    saveSettings({
      ...DEFAULT_SETTINGS,
      proxyBaseUrl: 'https://a-tunnel-that-expired.example.com',
    });

    expect(loadSettings().proxyBaseUrl).toBe(AWAAZ_SERVER_URL);
  });

  it('is used when nothing is saved at all', () => {
    expect(loadSettings().proxyBaseUrl).toBe(AWAAZ_SERVER_URL);
  });

  it('cannot be cleared by saving an empty one', () => {
    saveSettings({ ...DEFAULT_SETTINGS, proxyBaseUrl: '' });

    expect(loadSettings().proxyBaseUrl).toBe(AWAAZ_SERVER_URL);
  });

  it('decides on its own whether a key is needed', () => {
    const settings = loadSettings();

    // One or the other, never both, and never neither.
    expect(usesProxy(settings)).toBe(!requiresApiKey(settings));
    expect(usesProxy(settings)).toBe(AWAAZ_SERVER_URL.trim().length > 0);
  });
});

describe('everything else', () => {
  it('still keeps what the user changed', () => {
    saveSettings({
      ...DEFAULT_SETTINGS,
      ttsEnabled: false,
      maxStepsTotal: 12,
      runMode: 'dryRun',
    });

    const loaded = loadSettings();
    expect(loaded.ttsEnabled).toBe(false);
    expect(loaded.maxStepsTotal).toBe(12);
    expect(loaded.runMode).toBe('dryRun');
  });

  it('fills in a field a newer version added', () => {
    // A v1 payload, written before several of today's fields existed.
    storage.set(
      'settings:v1',
      JSON.stringify({ ttsEnabled: false, sttLocale: 'hi-IN' }),
    );

    const loaded = loadSettings();
    expect(loaded.ttsEnabled).toBe(false);
    expect(loaded.maxStepsTotal).toBe(DEFAULT_SETTINGS.maxStepsTotal);
    expect(loaded.blockedPackages).toEqual(DEFAULT_SETTINGS.blockedPackages);
    // Language is worked out per run now; a leftover must not reappear as a setting.
    expect(loaded as { sttLocale?: string }).not.toHaveProperty('sttLocale');
  });

  it('falls back to the defaults rather than throwing on a corrupt value', () => {
    storage.set('settings:v1', '{not json');

    expect(loadSettings().maxStepsTotal).toBe(DEFAULT_SETTINGS.maxStepsTotal);
  });
});
