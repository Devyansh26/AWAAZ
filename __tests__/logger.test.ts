import { redact } from '../src/util/logger';

/**
 * The logger is a security control, not a convenience: Awaaz holds an LLM API key and
 * logs HTTP activity while debugging an agent run.
 */
describe('redact', () => {
  it('hides bearer tokens but keeps the surrounding text', () => {
    const out = redact(
      'POST /chat/completions Authorization: Bearer sk-abc123def456ghi789',
    );

    expect(out).not.toContain('sk-abc123def456ghi789');
    expect(out).toContain('/chat/completions');
  });

  it('hides api-key header values in either quoting style', () => {
    expect(redact('{"api-key": "9f8e7d6c5b4a39281706"}')).not.toContain(
      '9f8e7d6c5b4a39281706',
    );
    expect(redact("api_key='9f8e7d6c5b4a39281706'")).not.toContain(
      '9f8e7d6c5b4a39281706',
    );
  });

  it('hides bare key-shaped strings', () => {
    const key = 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6';

    expect(redact(`using ${key} for Azure`)).not.toContain(key);
  });

  it('leaves ordinary agent logs readable', () => {
    const line = 'step 3: click node 12 on com.android.chrome -> success';

    expect(redact(line)).toBe(line);
  });

  it('leaves short identifiers alone', () => {
    expect(redact('snapshotId=1042 package=com.whatsapp')).toBe(
      'snapshotId=1042 package=com.whatsapp',
    );
  });
});
