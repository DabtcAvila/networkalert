/** Tipos mínimos para quien usa el armado desde TypeScript (el Worker). La forma completa está en ingest/armar.mjs. */
export type Instantanea = { version: number; generated_at: string; alerts: unknown[]; sources: { id: string; ok: boolean | null }[]; counts: { sources_total: number } & Record<string, unknown> } & Record<string, unknown>;
export function armar(previa: unknown, opciones?: { solo?: ((fuente: { id: string; kind: string }) => boolean) | null }): Promise<Instantanea>;
export function demasiadasCaidas(snapshot: Instantanea): boolean;
