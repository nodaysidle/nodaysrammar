(() => {
  function normalizeDomain(value) {
    if (typeof value !== 'string') return null;
    const candidate = value.trim();
    if (!candidate || /[\s/?#@\\]/.test(candidate)) return null;

    let hostname;
    try {
      const parsed = new URL('http://' + candidate);
      if (parsed.port || parsed.pathname !== '/' || parsed.search || parsed.hash) return null;
      hostname = parsed.hostname.toLowerCase().replace(/\.$/, '');
    } catch {
      return null;
    }

    if (!hostname || hostname.length > 253) return null;
    const labels = hostname.split('.');
    if (labels.some((label) =>
      label.length === 0 ||
      label.length > 63 ||
      !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)
    )) {
      return null;
    }
    return hostname;
  }

  function isHostBlocked(hostname, blockedDomains) {
    const host = normalizeDomain(hostname);
    if (!host || !Array.isArray(blockedDomains)) return false;

    return blockedDomains.some((domain) => {
      const blockedDomain = normalizeDomain(domain);
      return blockedDomain && (
        host === blockedDomain ||
        host.endsWith('.' + blockedDomain)
      );
    });
  }

  globalThis.NodaysrammarDomainMatcher = Object.freeze({
    normalizeDomain,
    isHostBlocked
  });
})();
