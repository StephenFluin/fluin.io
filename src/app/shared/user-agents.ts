/**
 * A short name for who sent a request, from its User-Agent, so reads of /llms.txt and the markdown posts can be
 * counted by agent. Dependency-free, so the server and Node's test runner can both load it.
 */

/** Tokens AI crawlers, assistants and search engines put in their User-Agent, checked in order */
const KNOWN_AGENTS: [token: string, name: string][] = [
    ['ChatGPT-User', 'ChatGPT-User'],
    ['OAI-SearchBot', 'OAI-SearchBot'],
    ['GPTBot', 'GPTBot'],
    ['Claude-User', 'Claude-User'],
    ['Claude-SearchBot', 'Claude-SearchBot'],
    ['ClaudeBot', 'ClaudeBot'],
    ['anthropic-ai', 'anthropic-ai'],
    ['Perplexity-User', 'Perplexity-User'],
    ['PerplexityBot', 'PerplexityBot'],
    ['Google-CloudVertexBot', 'Google-CloudVertexBot'],
    ['Googlebot', 'Googlebot'],
    ['bingbot', 'Bingbot'],
    ['Applebot', 'Applebot'],
    ['DuckAssistBot', 'DuckAssistBot'],
    ['meta-externalagent', 'Meta-ExternalAgent'],
    ['meta-webindexer', 'Meta-WebIndexer'],
    ['Amazonbot', 'Amazonbot'],
    ['Bytespider', 'Bytespider'],
    ['CCBot', 'CCBot'],
    ['cohere-ai', 'cohere-ai'],
    ['MistralAI-User', 'MistralAI-User'],
    ['Diffbot', 'Diffbot'],
    // Scripts and coding agents fetching with a plain HTTP client
    ['curl/', 'curl'],
    ['python-requests', 'python-requests'],
    ['python-httpx', 'python-httpx'],
    ['axios/', 'axios'],
    ['node-fetch', 'node-fetch'],
    ['undici', 'node'],
    ['Go-http-client', 'go-http-client'],
];

/** Every name agentName() can return (a new one must be added here to show on the public traffic page) */
export const AGENT_NAMES: ReadonlySet<string> = new Set([
    ...KNOWN_AGENTS.map(([, name]) => name),
    'unknown',
    'other-bot',
    'browser',
    'other',
]);

export function agentName(userAgent: string | undefined): string {
    if (!userAgent) {
        return 'unknown';
    }
    const lower = userAgent.toLowerCase();
    const known = KNOWN_AGENTS.find(([token]) => lower.includes(token.toLowerCase()));
    if (known) {
        return known[1];
    }
    if (/bot|crawler|spider|fetcher/i.test(userAgent)) {
        return 'other-bot';
    }
    // Real browsers (and agents that pretend to be one)
    return userAgent.startsWith('Mozilla/') ? 'browser' : 'other';
}
