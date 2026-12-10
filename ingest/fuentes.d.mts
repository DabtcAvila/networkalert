/** Tipos mínimos de lo que el Worker toma del recolector. */
export const PLATAFORMAS: { id: string; name: string; base: string; grupo: string; cuenta?: boolean }[];
export const RUTA_KEV: string;
export function rutasGhsa(ahora?: number): string[];
export function configurar(valores: Record<string, string | undefined>): void;
