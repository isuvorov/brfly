import { describe, expect, test } from 'bun:test';
import { formatReport, isDaemonCommand, parseDaemonArgs } from '../src/commands/daemon.js';
import { parseLaunchctlPrint } from '../src/daemon/launchctl.js';
import {
  buildInfoPlist,
  findAppIcon,
  launcherBundleId,
  launcherFingerprint,
  launcherPaths,
  parseIdentities,
  pickIdentity,
} from '../src/daemon/launcher.js';
import { buildTailArgs } from '../src/daemon/logs.js';
import { planUp, stableExecPath, withoutPath } from '../src/daemon/ops.js';
import { DAEMON_LABEL, daemonPaths, logDir, serviceId } from '../src/daemon/paths.js';
import {
  buildPath,
  buildPlist,
  collectEnvironment,
  escapeXml,
  programArguments,
  readPlistEnv,
} from '../src/daemon/plist.js';

describe('daemon paths', () => {
  test('logs live under XDG data, not ~/Library/Logs', () => {
    expect(logDir('/home/u', {})).toBe('/home/u/.local/share/brfly/logs');
    expect(logDir('/home/u', { XDG_DATA_HOME: '/data' })).toBe('/data/brfly/logs');
    expect(logDir('/home/u', { BRFLY_LOG_DIR: '/logs' })).toBe('/logs');
    const paths = daemonPaths('/Users/me', {});
    expect(paths.plist).toBe(`/Users/me/Library/LaunchAgents/${DAEMON_LABEL}.plist`);
    expect(paths.outLog).toBe('/Users/me/.local/share/brfly/logs/server.log');
    expect(paths.errLog).toBe('/Users/me/.local/share/brfly/logs/server.error.log');
    expect(serviceId(501)).toBe('gui/501/com.isuvorov.brfly');
  });
});

describe('plist', () => {
  test('PATH has the runtime dir first, then the shell PATH and Homebrew, without repeats', () => {
    expect(buildPath('/opt/homebrew/bin/node', '/usr/bin:/custom')).toBe(
      '/opt/homebrew/bin:/usr/bin:/custom:/usr/local/bin:/bin:/usr/sbin:/sbin',
    );
  });

  test('environment forwards BRFLY_*, drops config-file keys and pins port, host and key', () => {
    const env = collectEnvironment({
      execPath: '/opt/homebrew/bin/node',
      home: '/Users/me',
      env: {
        BRFLY_LLM_MODEL: 'gpt',
        BRFLY_THREADS: '6',
        XDG_DATA_HOME: '/data',
        SECRET_OF_SHELL: 'x',
        NO_COLOR: '1',
        PATH: '/usr/bin',
      },
      fromConfigFile: ['BRFLY_THREADS'],
      port: 9000,
      host: '0.0.0.0',
      apiKey: 'k',
      color: true,
    });
    expect(env).toMatchObject({
      BRFLY_LLM_MODEL: 'gpt',
      XDG_DATA_HOME: '/data',
      BRFLY_PORT: '9000',
      BRFLY_HOST: '0.0.0.0',
      BRFLY_API_KEY: 'k',
      BRFLY_DAEMON: '1',
      FORCE_COLOR: '1',
      HOME: '/Users/me',
    });
    expect(env.BRFLY_THREADS).toBeUndefined();
    expect(env.SECRET_OF_SHELL).toBeUndefined();
    expect(env.NO_COLOR).toBeUndefined();
  });

  test('runs "<runtime> <cli> serve" and survives a round trip of its env', () => {
    const plist = buildPlist({
      label: DAEMON_LABEL,
      programArguments: programArguments('/opt/homebrew/bin/node', '/lib/cli.js'),
      environment: { BRFLY_API_KEY: 'a&b<c>"d\'', BRFLY_PORT: '8765' },
      workingDirectory: '/Users/me',
      outLog: '/o.log',
      errLog: '/e.log',
    });
    expect(plist).toContain(
      '<string>/opt/homebrew/bin/node</string>\n    <string>/lib/cli.js</string>\n    <string>serve</string>',
    );
    expect(plist).toContain('<key>SuccessfulExit</key>\n    <false/>');
    expect(plist).toContain('<key>StandardErrorPath</key>\n  <string>/e.log</string>');
    expect(readPlistEnv(plist, 'BRFLY_API_KEY')).toBe('a&b<c>"d\'');
    expect(readPlistEnv(plist, 'BRFLY_PORT')).toBe('8765');
    expect(readPlistEnv(plist, 'NOPE')).toBeUndefined();
    expect(escapeXml('<&>')).toBe('&lt;&amp;&gt;');
  });
});

describe('launchctl', () => {
  test('parses print output', () => {
    expect(
      parseLaunchctlPrint({
        code: 0,
        stdout:
          'gui/501/com.isuvorov.brfly = {\n\tstate = running\n\tpid = 4242\n\tlast exit code = 0\n}',
        stderr: '',
      }),
    ).toEqual({ loaded: true, running: true, pid: 4242, lastExitCode: 0 });
    expect(
      parseLaunchctlPrint({
        code: 0,
        stdout: '\tstate = not running\n\tlast exit code = 1\n',
        stderr: '',
      }),
    ).toEqual({ loaded: true, running: false, lastExitCode: 1 });
    expect(
      parseLaunchctlPrint({ code: 113, stdout: '', stderr: 'Could not find service' }),
    ).toEqual({
      loaded: false,
      running: false,
    });
  });
});

describe('planUp', () => {
  const base = { installed: true, stale: false, loaded: true, healthy: true };
  test('does the least that gets it running with current settings', () => {
    expect(planUp({ ...base, installed: false })).toBe('install');
    expect(planUp({ ...base, stale: true })).toBe('reinstall');
    expect(planUp(base)).toBe('nothing');
    expect(planUp({ ...base, healthy: false })).toBe('restart');
    expect(planUp({ ...base, healthy: false, loaded: false })).toBe('start');
  });
});

describe('withoutPath', () => {
  test('a different shell PATH alone does not make the plist stale', () => {
    const plist = (path: string, port: string) =>
      buildPlist({
        label: DAEMON_LABEL,
        programArguments: ['/node', '/cli.js', 'serve'],
        environment: { BRFLY_PORT: port, PATH: path },
        workingDirectory: '/',
        outLog: '/o',
        errLog: '/e',
      });
    expect(withoutPath(plist('/a:/b', '1'))).toBe(withoutPath(plist('/c', '1')));
    expect(withoutPath(plist('/a', '1'))).not.toBe(withoutPath(plist('/a', '2')));
  });
});

describe('stableExecPath', () => {
  test('leaves non-Cellar paths alone', () => {
    expect(stableExecPath('/usr/bin/node')).toBe('/usr/bin/node');
    expect(stableExecPath('/Users/me/.bun/bin/bun')).toBe('/Users/me/.bun/bin/bun');
  });
});

describe('logs', () => {
  test('tail -F survives rotation', () => {
    expect(buildTailArgs({ follow: true, lines: 20 }, ['/a', '/b'])).toEqual([
      '-n',
      '20',
      '-F',
      '/a',
      '/b',
    ]);
    expect(buildTailArgs({}, ['/a'])).toEqual(['-n', '50', '/a']);
  });
});

describe('brfly daemon args', () => {
  test('detects daemon and logs', () => {
    expect(isDaemonCommand(['daemon'])).toBe(true);
    expect(isDaemonCommand(['logs', '-f'])).toBe(true);
    expect(isDaemonCommand(['t', 'daemon'])).toBe(false);
  });

  test('no action is up and follows; logs is daemon logs', () => {
    expect(parseDaemonArgs(['daemon'])).toMatchObject({ action: 'up', follow: true, noKey: false });
    expect(parseDaemonArgs(['daemon', 'up'])).toMatchObject({ action: 'up', follow: false });
    expect(
      parseDaemonArgs(['daemon', 'install', '-p', '9000', '--host', '0.0.0.0', '--no-key']),
    ).toMatchObject({
      action: 'install',
      port: 9000,
      host: '0.0.0.0',
      noKey: true,
    });
    expect(parseDaemonArgs(['logs', '-f', '-n', '5', '--err'])).toMatchObject({
      action: 'logs',
      follow: true,
      lines: 5,
      stream: 'err',
    });
    expect(() => parseDaemonArgs(['daemon', 'explode'])).toThrow('Unknown daemon action');
  });

  test('the report shows the key only when asked', () => {
    const report = {
      action: 'install' as const,
      did: 'installed',
      ok: true,
      installed: true,
      loaded: true,
      running: true,
      healthy: true,
      pid: 42,
      url: 'http://127.0.0.1:8765',
      plist: '/p.plist',
      logs: { out: '/o.log', err: '/e.log' },
      apiKey: 'k3y',
      warnings: ['careful'],
    };
    expect(formatReport(report)).not.toContain('k3y');
    const shown = formatReport(report, true);
    expect(shown).toContain('k3y');
    expect(shown).toContain('running (pid 42)');
    expect(shown).toContain('careful');
  });
});

describe('brfly.app launcher', () => {
  test('the job starts through the launcher and is attributed to its bundle', () => {
    const plist = buildPlist({
      label: DAEMON_LABEL,
      programArguments: programArguments(
        '/opt/homebrew/bin/node',
        '/lib/cli.js',
        '/x/brfly.app/Contents/MacOS/brfly',
      ),
      environment: {},
      workingDirectory: '/',
      outLog: '/o',
      errLog: '/e',
      associatedBundleId: launcherBundleId,
    });
    expect(plist).toContain(
      '<string>/x/brfly.app/Contents/MacOS/brfly</string>\n    <string>/opt/homebrew/bin/node</string>',
    );
    expect(plist).toContain(
      '<key>AssociatedBundleIdentifiers</key>\n  <array>\n    <string>com.isuvorov.brfly</string>',
    );
  });

  test('Info.plist: background-only app named brfly with the icon', () => {
    const info = buildInfoPlist({ icon: true });
    expect(info).toContain('<key>CFBundleName</key>\n  <string>brfly</string>');
    expect(info).toContain('<key>LSBackgroundOnly</key>\n  <true/>');
    expect(info).toContain('<key>CFBundleIconFile</key>\n  <string>AppIcon</string>');
  });

  test('picks Developer ID, then Apple Development; "-" means ad-hoc', () => {
    const identities = parseIdentities(
      '  1) 3D73955683DC27A412232B38E0D6FCFEBD29E3B6 "Apple Development: Me (ABC)"\n' +
        '  2) AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA "Developer ID Application: Me (XYZ)"\n' +
        '     2 valid identities found',
    );
    expect(identities).toHaveLength(2);
    expect(pickIdentity(identities)?.name).toStartWith('Developer ID');
    expect(pickIdentity(identities, 'Apple Development')?.hash).toStartWith('3D73');
    expect(pickIdentity(identities, '-')).toBeUndefined();
  });

  test('the icon ships in assets/, and changing it or the certificate means a rebuild', () => {
    const icon = findAppIcon();
    expect(icon).toEndWith('assets/AppIcon.icns');
    const adhoc = launcherFingerprint(icon);
    expect(launcherFingerprint(icon)).toBe(adhoc);
    expect(launcherFingerprint(icon, { hash: 'A'.repeat(40), name: 'x' })).not.toBe(adhoc);
    expect(launcherPaths('/Users/me', {}).executable).toBe(
      '/Users/me/.local/share/brfly/brfly.app/Contents/MacOS/brfly',
    );
  });

  test('--no-launcher', () => {
    expect(parseDaemonArgs(['daemon']).launcher).toBe(true);
    expect(parseDaemonArgs(['daemon', 'install', '--no-launcher']).launcher).toBe(false);
  });
});
