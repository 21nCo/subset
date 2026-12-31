import manifest from '../../package.json' with { type: 'json' };

/** This package's version, which the daemon it starts reports at `GET /v1/daemon`. */
export const DAEMON_VERSION = manifest.version;

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

function parse(version) {
  const match = typeof version === 'string' ? SEMVER.exec(version) : null;
  return match && { core: match.slice(1, 4).map(Number), prerelease: match[4]?.split('.') ?? [] };
}

/** The order of two prerelease identifiers: numbers by value and before names, names by their characters. */
function compareIdentifiers(left, right) {
  const [leftNumber, rightNumber] = [left, right].map((value) => (/^\d+$/.test(value) ? Number(value) : null));
  if (leftNumber !== null && rightNumber !== null) return leftNumber - rightNumber;
  if (leftNumber !== null) return -1;
  if (rightNumber !== null) return 1;
  return left < right ? -1 : Number(left > right);
}

/**
 * Whether a daemon reporting `version` is older than `current`, in semver order. A daemon from
 * before versions were reported (none) is older; a version that cannot be read is not.
 */
export function isOlderVersion(version, current) {
  if (version === undefined || version === null) return true;
  const [left, right] = [parse(version), parse(current)];
  if (!left || !right) return false;
  for (let index = 0; index < 3; index++) {
    if (left.core[index] !== right.core[index]) return left.core[index] < right.core[index];
  }
  // A prerelease comes before its release.
  if (!left.prerelease.length || !right.prerelease.length) return left.prerelease.length > 0 && !right.prerelease.length;
  for (let index = 0; index < Math.min(left.prerelease.length, right.prerelease.length); index++) {
    const order = compareIdentifiers(left.prerelease[index], right.prerelease[index]);
    if (order !== 0) return order < 0;
  }
  return left.prerelease.length < right.prerelease.length;
}
