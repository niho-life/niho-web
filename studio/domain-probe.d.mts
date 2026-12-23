/** `unknown` は時間切れや相手の一時的な障害で、つながっているかを決められないとき。 */
export type PublicDomainState = "connected" | "not_connected" | "unknown";
/** `blocked` は、ページは届くがフォームの送信（POST）が公開 Worker まで届かないとき。null は確かめられないとき。 */
export type PublicDomainForms = "ready" | "not_configured" | "blocked" | null;
export type PublicDomainProbe = { readonly state: PublicDomainState; readonly forms: PublicDomainForms };

export function probePublicDomain(target: { readonly hostname: string; readonly pathPrefix: string },
  request?: (url: string, init: RequestInit) => Promise<Response>): Promise<PublicDomainProbe>;
