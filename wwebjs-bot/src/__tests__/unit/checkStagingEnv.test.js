'use strict';

/**
 * scripts/check-staging-env.sh refuses a .env that could make the staging bot touch production.
 * It is a bash script: skipped where bash is not available.
 */

const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SCRIPT = path
  .join(__dirname, '..', '..', '..', 'scripts', 'check-staging-env.sh')
  .replace(/\\/g, '/');

const hasBash = spawnSync('bash', ['--version']).status === 0;
const suite = hasBash ? describe : describe.skip;

const GOOD = {
  USE_CORE_API: 'true',
  CORE_API_BASE_URL: 'https://staging-gateway.livsight.com',
  CLIENT_ID: 'livsight-bot-core-staging',
  BOT_HEALTH_PORT: '3100',
  BOT_INTERNAL_TOKEN: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2',
};

let dir;

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'staging-env-'));
});

afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function toFile(values, { eol = '\n' } = {}) {
  const file = path.join(dir, `env-${Math.random().toString(36).slice(2)}`);
  const body = Object.entries(values)
    .map(([key, value]) => `${key}=${value}`)
    .join(eol);
  fs.writeFileSync(file, body + eol);
  return file.replace(/\\/g, '/');
}

function check(file) {
  const result = spawnSync('bash', [SCRIPT, file], { encoding: 'utf8' });
  return { code: result.status, out: `${result.stdout}${result.stderr}` };
}

function withChange(change) {
  return check(toFile({ ...GOOD, ...change }));
}

function without(key) {
  const values = { ...GOOD };
  delete values[key];
  return check(toFile(values));
}

suite('check-staging-env.sh', () => {
  it('accepts a proper staging file', () => {
    const result = check(toFile(GOOD));
    expect(result.code).toBe(0);
    expect(result.out).toContain('looks safe');
  });

  it('accepts the staging gateway reached locally on the shared server', () => {
    expect(withChange({ CORE_API_BASE_URL: 'http://127.0.0.1:5000' }).code).toBe(0);
  });

  it('refuses a file that does not exist', () => {
    const result = check(path.join(dir, 'missing').replace(/\\/g, '/'));
    expect(result.code).toBe(1);
    expect(result.out).toContain('missing');
  });

  describe('backend', () => {
    it.each([
      'https://gateway.livsight.com',
      'https://gateway.livsight.com/',
      'https://gateway.livsight.com/api',
      'http://gateway.livsight.com',
    ])('refuses the production backend %s', (url) => {
      const result = withChange({ CORE_API_BASE_URL: url });
      expect(result.code).toBe(1);
      expect(result.out).toContain('PRODUCTION');
    });

    it('does not take the staging gateway for the production one', () => {
      expect(withChange({ CORE_API_BASE_URL: 'https://staging-gateway.livsight.com/' }).code).toBe(0);
    });

    it.each(['http://127.0.0.1:4000', 'http://localhost:4000/api'])(
      'refuses the production gateway of this server (%s)',
      (url) => {
        expect(withChange({ CORE_API_BASE_URL: url }).code).toBe(1);
      },
    );

    it('refuses a missing backend address', () => {
      expect(without('CORE_API_BASE_URL').code).toBe(1);
    });

    it('requires core mode', () => {
      expect(withChange({ USE_CORE_API: 'false' }).code).toBe(1);
      expect(without('USE_CORE_API').code).toBe(1);
    });
  });

  describe('WhatsApp session', () => {
    it("refuses the production bot's session", () => {
      const result = withChange({ CLIENT_ID: 'livsight-bot-staging' });
      expect(result.code).toBe(1);
      expect(result.out).toContain('production');
    });

    it('refuses a session name that does not say staging', () => {
      expect(withChange({ CLIENT_ID: 'livsight-bot-prod' }).code).toBe(1);
    });

    it('refuses a missing session name', () => {
      expect(without('CLIENT_ID').code).toBe(1);
    });
  });

  describe('health port', () => {
    it("refuses the production bot's port", () => {
      expect(withChange({ BOT_HEALTH_PORT: '3099' }).code).toBe(1);
    });

    it('refuses a missing port', () => {
      expect(without('BOT_HEALTH_PORT').code).toBe(1);
    });
  });

  describe('internal token', () => {
    it('refuses a missing token', () => {
      expect(without('BOT_INTERNAL_TOKEN').code).toBe(1);
    });

    it('refuses a short token', () => {
      expect(withChange({ BOT_INTERNAL_TOKEN: 'short' }).code).toBe(1);
    });

    it('refuses the local test token', () => {
      expect(withChange({ BOT_INTERNAL_TOKEN: 'livsight-local-test-secret' }).code).toBe(1);
    });
  });

  describe('file format', () => {
    it('reads a file with Windows line endings', () => {
      expect(check(toFile(GOOD, { eol: '\r\n' })).code).toBe(0);
    });

    it('reads quoted values', () => {
      const result = withChange({ CLIENT_ID: '"livsight-bot-core-staging"', BOT_HEALTH_PORT: "'3100'" });
      expect(result.code).toBe(0);
    });

    it('uses the last value when a key is written twice', () => {
      const file = path.join(dir, 'twice').replace(/\\/g, '/');
      fs.writeFileSync(
        file,
        Object.entries(GOOD)
          .map(([key, value]) => `${key}=${value}`)
          .join('\n') + '\nCORE_API_BASE_URL=https://gateway.livsight.com\n',
      );
      expect(check(file).code).toBe(1);
    });

    it('ignores a commented line', () => {
      const file = path.join(dir, 'commented').replace(/\\/g, '/');
      fs.writeFileSync(
        file,
        Object.entries(GOOD)
          .map(([key, value]) => `${key}=${value}`)
          .join('\n') + '\n# CORE_API_BASE_URL=https://gateway.livsight.com\n',
      );
      expect(check(file).code).toBe(0);
    });
  });

  it('never prints the secrets it reads', () => {
    const result = withChange({ CLIENT_ID: 'livsight-bot-staging' });
    expect(result.out).not.toContain(GOOD.BOT_INTERNAL_TOKEN);
  });
});
