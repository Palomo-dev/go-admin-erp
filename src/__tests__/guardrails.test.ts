/**
 * Guardarraíles automatizados — FASE 0 (Fundaciones).
 *
 * Tests que impiden regresiones en los bugs corregidos en F0.
 * Se ejecutan con `npm test` y deben pasar antes de cualquier PR.
 *
 * Casos cubiertos:
 * 1. Sin `organizationId: 1` / `organization_id: 1` hardcodeados en src/.
 * 2. Sin lecturas de tablas de plataforma desde el CRM.
 * 3. Sin `display_order` en el módulo CRM.
 * 4. `callService.ts` (muerto) no existe.
 * 5. Ningún `route.ts` bajo src/app/api toma `organizationId`/`organization_id`/`orgId`
 *    del body sin `getServerOrgContext`/`withOrg` (allow-list explícita de deuda legacy).
 * 6. Ningún archivo de servidor (src/app/api/**, src/lib/services/integrations/**,
 *    src/lib/services/crm/**, notificationService, ws-server) importa el cliente
 *    browser `@/lib/supabase/config` (allow-list explícita de deuda legacy).
 * 7. Todo `route.ts` bajo rutas webhook (/api/voice, /api/integrations/twilio,
 *    /api/integrations/whatsapp/webhook, /api/email/webhook, /api/webhooks) importa
 *    un verify* de `@/lib/security/webhookSignatures` (o `getServerOrgContext` si es
 *    ruta de sesión; allow-list para facebook/instagram y email/webhook).
 * 8. Ningún `.from('comm_settings')` encadena `.limit(1)` + `.single()` fuera de orgContext.
 * 9. `src/lib/crm/enums.ts` coincide con el snapshot de CHECKs `db-checks.json`.
 * 18. `vercel.json` ↔ `src/lib/jobs/schedule.ts`: los crons de `/api/crm/jobs/run`
 *     son exactamente el drenaje total (`*\/DRAIN_INTERVAL_MIN`) y las claves de
 *     `VERCEL_SCHEDULE_KINDS`; ningún otro archivo cablea la cadencia.
 * 20. Ningún archivo de src/ filtra `integration_connections` por
 *     `status = 'active'`: el CHECK real es draft|connected|paused|error|revoked.
 * 37. Hora oficial del servidor en dinero e inventario: suite propia en
 *     `src/__tests__/timezone/horaOficialGuardrails.test.ts` (corre con `npm test`
 *     y con `npm run test:tz-all`). El navegador no escribe la marca de tiempo del
 *     hecho (sale_date, opened_at, closed_at…) con el reloj del equipo.
 * 39. Variantes de un padre eliminado: src/ no elimina productos por RPC legadas
 *     ni con UPDATE directo, y toda función nueva que lea stock_levels + products
 *     lleva el predicado `pp_elim` (docs/inventario/VARIANTES-HUERFANAS.md).
 */

import * as fs from 'fs';
import * as path from 'path';
import * as ts from 'typescript';
import { DB_CHECK_ENUMS } from '@/lib/crm/enums';
import { DRAIN_INTERVAL_MIN, DRAIN_SCHEDULE, JOBS_RUN_PATH, JOBS_RUN_SCHEDULES, VERCEL_SCHEDULE_KINDS } from '@/lib/jobs/schedule';
import { ORIGENES_MOVIMIENTO_STOCK, esOrigenMovimientoValido } from '@/lib/inventario/origenesMovimientoStock';
import { VENTAS_TOOLS } from '@/lib/ai/agent/tools/ventas';
import { COMPRAS_TOOLS } from '@/lib/ai/agent/tools/compras';
import { CARGA_MASIVA_TOOLS } from '@/lib/ai/agent/tools/cargaMasiva';
import { FACTURAS_TOOLS } from '@/lib/ai/agent/tools/facturas';
import { ACTION_CATALOG } from '@/lib/ai/assistant/actionCatalog';

const SRC_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(SRC_ROOT, '..');

/**
 * Recorre recursivamente un directorio y devuelve todos los archivos
 * .ts/.tsx que coincen con un predicado.
 */
function walkDir(dir: string, files: string[] = []): string[] {
  if (!fs.existsSync(dir)) return files;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory() && entry.name !== 'node_modules' && entry.name !== '.next') {
      walkDir(fullPath, files);
    } else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) {
      files.push(fullPath);
    }
  }
  return files;
}

function readFile(filePath: string): string {
  return fs.readFileSync(filePath, 'utf-8');
}

function rel(filePath: string): string {
  return path.relative(SRC_ROOT, filePath).replace(/\\/g, '/');
}

/**
 * Filtra archivos que no deben revisarse (tests, mocks, este archivo).
 */
function isExcluded(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, '/');
  return (
    normalized.includes('__tests__') ||
    normalized.includes('.test.') ||
    normalized.includes('.spec.') ||
    normalized.includes('guardrails.test') ||
    normalized.includes('/mocks/') ||
    normalized.includes('node_modules')
  );
}

function stripCommentsAndStrings(line: string): string {
  let result = line;
  result = result.replace(/'(?:[^'\\]|\\.)*'/g, "''");
  result = result.replace(/"(?:[^"\\]|\\.)*"/g, '""');
  result = result.replace(/`(?:[^`\\]|\\.)*`/g, '``');
  const inlineCommentIdx = result.indexOf('//');
  if (inlineCommentIdx >= 0) {
    result = result.substring(0, inlineCommentIdx);
  }
  return result;
}

function isCommentLine(trimmed: string): boolean {
  return (
    trimmed.startsWith('//') ||
    trimmed.startsWith('*') ||
    trimmed.startsWith('/*') ||
    trimmed.startsWith('*/')
  );
}

/** Quita comentarios de bloque y de línea de un archivo completo. */
function stripAllComments(content: string): string {
  return content
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((l) => (isCommentLine(l.trim()) ? '' : l.replace(/\/\/.*$/, '')))
    .join('\n');
}

describe('F0 Guardarraíles', () => {
  jest.setTimeout(60000); // Escaneo de src/ puede tardar

  // === Caso 1: Sin organizationId: 1 / organization_id: 1 hardcodeados ===
  describe('1. Sin organizationId hardcodeado a 1', () => {
    const allFiles = walkDir(SRC_ROOT).filter((f) => !isExcluded(f));
    const violations: string[] = [];

    beforeAll(() => {
      for (const file of allFiles) {
        const content = readFile(file);
        const lines = content.split('\n');
        lines.forEach((line, idx) => {
          const trimmed = line.trim();
          if (isCommentLine(trimmed)) return;
          const cleaned = stripCommentsAndStrings(line);
          if (/organizationId\s*:\s*1\b/.test(cleaned) || /organization_id\s*:\s*1\b/.test(cleaned)) {
            violations.push(`${rel(file)}:${idx + 1}: ${trimmed}`);
          }
        });
      }
    });

    test('no hay organizationId: 1 en código de producción', () => {
      if (violations.length > 0) {
        console.error('Violaciones encontradas:\n' + violations.join('\n'));
      }
      expect(violations).toHaveLength(0);
    });
  });

  // === Caso 2: Sin lecturas de tablas de plataforma ===
  describe('2. Sin lecturas de tablas de plataforma desde el CRM', () => {
    const platformTables = ['subscriptions', 'plans', 'sellers', 'payout'];
    const crmPaths = [
      path.join(SRC_ROOT, 'components', 'crm'),
      path.join(SRC_ROOT, 'app', 'api', 'crm'),
      path.join(SRC_ROOT, 'app', 'app', 'crm'),
      path.join(SRC_ROOT, 'lib', 'services', 'crm'),
    ];
    const violations: string[] = [];

    beforeAll(() => {
      for (const crmPath of crmPaths) {
        const files = walkDir(crmPath).filter((f) => !isExcluded(f));
        for (const file of files) {
          const content = readFile(file);
          for (const table of platformTables) {
            const pattern = new RegExp(`\\.from\\(['"]${table}`, 'g');
            if (pattern.test(content)) {
              violations.push(`${rel(file)}: referencia a tabla de plataforma '${table}'`);
            }
          }
        }
      }
    });

    test('el CRM no lee tablas de plataforma', () => {
      if (violations.length > 0) {
        console.error('Violaciones encontradas:\n' + violations.join('\n'));
      }
      expect(violations).toHaveLength(0);
    });
  });

  // === Caso 3: Sin display_order en el módulo CRM ===
  describe('3. Sin display_order en el módulo CRM', () => {
    const crmPaths = [
      path.join(SRC_ROOT, 'components', 'crm'),
      path.join(SRC_ROOT, 'app', 'api', 'crm'),
      path.join(SRC_ROOT, 'app', 'app', 'crm'),
      path.join(SRC_ROOT, 'lib', 'services', 'crm'),
    ];
    const violations: string[] = [];

    beforeAll(() => {
      for (const crmPath of crmPaths) {
        const files = walkDir(crmPath).filter((f) => !isExcluded(f));
        for (const file of files) {
          const content = readFile(file);
          const lines = content.split('\n');
          lines.forEach((line, idx) => {
            const trimmed = line.trim();
            if (isCommentLine(trimmed)) return;
            const cleaned = stripCommentsAndStrings(line);
            if (/display_order/.test(cleaned)) {
              violations.push(`${rel(file)}:${idx + 1}: ${trimmed}`);
            }
          });
        }
      }
    });

    test('el CRM no usa display_order (debe usar position)', () => {
      if (violations.length > 0) {
        console.error('Violaciones encontradas:\n' + violations.join('\n'));
      }
      expect(violations).toHaveLength(0);
    });
  });

  // === Caso 4: callService.ts (muerto, G1/G2) fue eliminado en F0 ===
  describe('4. callService.ts eliminado', () => {
    test('src/lib/services/callService.ts no existe (código muerto eliminado en F0)', () => {
      const callServicePath = path.join(SRC_ROOT, 'lib', 'services', 'callService.ts');
      expect(fs.existsSync(callServicePath)).toBe(false);
    });

    test('nadie importa @/lib/services/callService', () => {
      const offenders = walkDir(SRC_ROOT)
        .filter((f) => !isExcluded(f))
        .filter((f) => /['"]@\/lib\/services\/callService['"]/.test(readFile(f)))
        .map(rel);
      expect(offenders).toEqual([]);
    });
  });

  // === Caso 5: organizationId del body sin getServerOrgContext ===
  describe('5. Rutas de escritura: la organización sale de la sesión y un body ajeno responde 403', () => {
    /**
     * F0-SEC r2 (sub-parte C): el guardarraíl pasó de comparar a NIVEL DE
     * ARCHIVO («aparece org en body» vs «aparece getServerOrgContext») a
     * comprobar cada HANDLER EXPORTADO (`export async function POST` /
     * `export const POST = withOrg(`…). Antes, un `POST` que leyera la
     * organización del body pasaba solo porque el `GET` del mismo archivo
     * tenía sesión (tester F0-SEC r1, fallo 6: `crm/renewals/sync`).
     *
     * Dos ámbitos:
     *
     * (A) ESTRICTO — `crm/**` y `ai-assistant/**`. Todo handler POST/PUT/PATCH/
     *     DELETE debe cumplir las dos mitades de la regla dura 5:
     *       (a) resolver la organización por sesión en el propio handler
     *           (`withOrg(`, `getServerOrgContext(`, `getServerOrgContextFor(`,
     *           `withWhatsAppRoute(`), y
     *       (b) llamar al punto único que convierte una organización ajena en
     *           403 + registro: `readOrgBody(` (`@/lib/security/organizationBody`)
     *           o sus envoltorios `rejectForeignOrganization(` (F12/F13),
     *           `foreignOrgResponse(` (F10) o `foreignOrganizationInBody(`.
     *     La llamada puede vivir en un helper LOCAL del archivo que el handler
     *     invoque. Y si es la sobrecarga síncrona (`readOrgBody(ctx, body)`,
     *     porque la ruta parseó el JSON/FormData para su propio 400), debe
     *     llevar `{ request }` para que la query string también se compruebe
     *     (deuda C de F0-SEC); basta con que el mismo handler tenga además
     *     `readOrgBody(ctx, request)`. Quedan fuera automáticamente los handlers de cron
     *     (`withCron(` / `verifyCronSecret(`) y los webhooks firmados
     *     (`verify*` de `webhookSignatures`, `constructEvent`, documenso): ahí
     *     no hay sesión y la organización sale de la firma o de la fila.
     *     `STRICT_ALLOWLIST`: rutas que todavía no cumplen (b), con motivo.
     *     Prohibido añadir entradas nuevas sin motivo; quitar cuando se migren.
     *
     * (B) LEGACY — resto de `src/app/api`: si un handler lee la organización
     *     del body/query, ese MISMO handler debe tener el contexto de sesión.
     *     `ALLOWLIST` = deuda anterior a F0 (Bearer + getUser, Stripe, cron,
     *     webhooks propios). Cada fase que las toque debe migrarlas y quitarlas.
     */
    const STRICT_ALLOWLIST = new Map<string, string>([
      // Propiedad de la sesión F10–F13 (2026-09-15): handlers que aún no llaman al
      // punto único. Cambio exacto por archivo en
      // docs/crm-revenue-os/rondas/F0-SEC-CD-builder-r2.md §(b). Sus POST/PATCH con
      // body ya usan `rejectForeignOrganization`; faltan los DELETE/POST sin body.
    ]);

    const ALLOWLIST = new Set<string>([
      // `integrations/whatsapp/oauth/callback`: salió el 2026-09-24 (GO-sec). El
      // motivo que tenía aquí («org en `state` firmado por Meta») no era cierto:
      // no había `state` ni sesión y la organización salía del body. Ahora es
      // `withOrg({ admin: true })` + `readOrgBody`; ver 27b.
      // Cobros QR del POS (redeban, breb, bancolombia, bold) y qr/auto-match:
      // migrados a withOrg + readOrgBody el 2026-09-24 (GO-sec); ver 27b.
      // `modules`, `modules/pages` y `modules/audit`: migradas el 2026-09-24
      // (F-76 + la parte pendiente de F-77). Las dos primeras a
      // `withOrg` + `readOrgBody` (`{ admin: true }` en los POST) y la tercera
      // a `withPlatformAdmin`. Ya NO están en esta allow-list: si alguien
      // vuelve a leer la organización del body sin sesión, este caso lo caza.
      // GO-sec (2026-09-24): salieron de aquí `stripe/*`, `subscriptions/*`,
      // `organization/enterprise` y `pms/ical/sync` (sesión + membresía +
      // permiso: `contextoDeFacturacion`, `getServerOrgContext` o `withOrg`), y
      // `categorias/reglas` y `organization/members`, que se borraron (código
      // muerto; el segundo dejaba a cualquiera meterse como admin de cualquier
      // organización). Ver el caso 31.
    ]);

    const BODY_ORG_PATTERNS = [
      /\b(body|req|request|json|data|payload)\??\.(organizationId|organization_id|orgId)\b/,
      /\{[^}]*\b(organizationId|organization_id|orgId)\b[^}]*\}\s*=\s*(await\s+)?(request|req)\.json\(\)/,
      /\{[^}]*\b(organizationId|organization_id|orgId)\b[^}]*\}\s*=\s*body\b/,
    ];
    // `withPlatformAdmin` (GO-sec 2026-09-23): sesión + admin de PLATAFORMA
    // verificado con `fn_is_platform_admin()`. Ahí la organización del body es
    // la organización cliente que la plataforma elige como destino (tarifa,
    // payout), no la del usuario: rutas `payfac/commission` y `payfac/payouts`.
    // `contextoDeFacturacion` (GO-sec 2026-09-24, `src/lib/stripe/contextoFacturacion.ts`)
    // es `getServerOrgContextFor` + permiso de facturación: la organización del
    // body solo vale si el usuario de la sesión es miembro activo de ella.
    const SESSION_RE = /\b(withOrg|getServerOrgContext|getServerOrgContextFor|withWhatsAppRoute|withPlatformAdmin|contextoDeFacturacion)\s*\(/;
    // verifyWebOrdersSecret: /api/web-orders/** (tienda web → ERP), fail-closed.
    const CRON_RE = /\b(withCron|verifyCronSecret|verifyWebOrdersSecret)\s*\(/;
    // Solo verificaciones de FIRMA. `isPlaceholderCredential` no lo es: mencionarla
    // eximía al handler del contrato (tester r2, mutación M17).
    const WEBHOOK_RE = /\b(verifyTwilioWebhook|verifyTwilioRequest|verifyMetaSignature|verifyResendWebhook|constructEvent|verifyDocumensoWebhook|verifyElevenLabsWebhook)\s*\(|webhooks\.constructEvent/;
    const FOREIGN_RE = /\b(readOrgBody|rejectForeignOrganization|foreignOrgResponse|foreignOrganizationInBody)(?:<[^>]*>)?\s*\(/;
    // Deuda C de F0-SEC (cerrada 2026-09-16): la sobrecarga síncrona
    // `readOrgBody(ctx, bodyYaParseado)` solo mira la query string si recibe
    // `{ request }` en las opciones. Un handler estricto que la use sin esa
    // opción deja pasar `?organization_id=999` (37 rutas lo hacían), salvo que
    // en el mismo handler ya haya `readOrgBody(ctx, request)`, que sí la mira.
    const REQUEST_ARG_RE = /^_?(?:req|request|nextReq|nextRequest)$/;
    const READ_ORG_BODY_CALL_RE = /\breadOrgBody(?:<[^>]*>)?\s*\(/g;
    const OPTS_REQUEST_RE = /[{,]\s*request\s*[:,}]/;
    const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
    const HANDLER_RE = /^export\s+(?:const|async\s+function|function)\s+(GET|POST|PUT|PATCH|DELETE)\b/;
    // Reexportaciones `export { POST } from '…'` / `export { handler as POST } from '…'`:
    // el cuerpo vive en otro archivo y este guardarraíl no lo ve (tester C+D r3,
    // mutante G7b; QA r3 «A»). En ámbito estricto se prohíben salvo hacia `crm/webhooks/`.
    const REEXPORT_RE = /^export\s*\{[^}]*\b(GET|POST|PUT|PATCH|DELETE)\b[^}]*\}\s*from\s*['"]([^'"]+)['"]/gm;
    function reexportsHandlers(content: string): string[] {
      const targets: string[] = [];
      let rx: RegExpExecArray | null;
      REEXPORT_RE.lastIndex = 0;
      while ((rx = REEXPORT_RE.exec(content))) if (!/crm\/webhooks\//.test(rx[2])) targets.push(rx[2]);
      return targets;
    }
    const TOP_LEVEL_RE = /^(export\s|async function |function |const |let |type |interface )/;

    type Handler = { method: string; text: string };

    /** Divide un route.ts (sin comentarios) en sus handlers exportados. */
    function splitHandlers(content: string): Handler[] {
      const lines = content.split(/\r?\n/);
      const starts: Array<{ line: number; method: string }> = [];
      lines.forEach((l, i) => {
        const m = HANDLER_RE.exec(l);
        if (m) starts.push({ line: i, method: m[1] });
      });
      return starts.map(({ line, method }, k) => {
        let end = k + 1 < starts.length ? starts[k + 1].line : lines.length;
        for (let t = line + 1; t < end; t++) {
          if (TOP_LEVEL_RE.test(lines[t])) {
            end = t;
            break;
          }
        }
        return { method, text: lines.slice(line, end).join('\n') };
      });
    }

    /**
     * Nombres de funciones/constantes locales cuyo cuerpo contiene `re`.
     *
     * El cuerpo de un helper acaba en la SIGUIENTE LÍNEA DE NIVEL SUPERIOR
     * (`TOP_LEVEL_RE`, la misma técnica que `splitHandlers`), no en la siguiente
     * declaración que case con `declRe`. Antes, como `export async function
     * POST` no casa con `declRe`, un `function fail()` declarado antes de los
     * handlers «contenía» el `readOrgBody` de todos ellos y cualquier handler
     * que llamara a `fail(` pasaba sin `readOrgBody` propio: 15 handlers ciegos
     * (tester r2 fallo 2, QA r2 §2, mutación M18).
     */
    function localHelperBodies(content: string): Array<{ name: string; text: string }> {
      const bodies: Array<{ name: string; text: string }> = [];
      const declRe = /^(?:async\s+)?function\s+(\w+)\s*\(|^const\s+(\w+)\s*=\s*(?:async\s*)?(?:\(|function)/gm;
      const nextTopLevel = new RegExp(TOP_LEVEL_RE.source.replace('^', '\\n'));
      const decls: Array<{ name: string; start: number }> = [];
      let m: RegExpExecArray | null;
      while ((m = declRe.exec(content))) decls.push({ name: m[1] ?? m[2], start: m.index });
      decls.forEach((d, i) => {
        let end = i + 1 < decls.length ? decls[i + 1].start : content.length;
        const next = content.slice(d.start + 1, end).search(nextTopLevel);
        if (next >= 0) end = d.start + 1 + next;
        bodies.push({ name: d.name, text: content.slice(d.start, end) });
      });
      return bodies;
    }

    function localHelpersMatching(content: string, re: RegExp): string[] {
      return localHelperBodies(content).filter((h) => re.test(h.text)).map((h) => h.name);
    }

    function usesHelper(handler: Handler, helpers: string[]): boolean {
      return helpers.some((h) => new RegExp(`\\b${h}\\s*\\(|\\b${h}\\b\\s*[;,)]`).test(handler.text));
    }

    /** Argumentos de nivel superior de la llamada que empieza en `open` (índice del `(`). */
    function callArgs(text: string, open: number): string[] {
      let depth = 0;
      let cur = '';
      const args: string[] = [];
      for (let i = open; i < text.length; i++) {
        const c = text[i];
        if ('({['.includes(c)) depth++;
        if (')}]'.includes(c)) depth--;
        if (i === open) continue;
        if (depth === 0) {
          if (cur.trim()) args.push(cur.trim());
          return args;
        }
        if (c === ',' && depth === 1) {
          args.push(cur.trim());
          cur = '';
        } else cur += c;
      }
      return args;
    }

    /**
     * Llamadas a la sobrecarga síncrona `readOrgBody(ctx, bodyYaParseado)` que
     * NO pasan `{ request }` y, por tanto, no ven la query string. Devuelve las
     * llamadas ofensoras salvo que el mismo texto ya tenga una llamada con la
     * `Request` (`readOrgBody(ctx, request)`), que sí la comprueba.
     */
    function syncReadsWithoutQuery(text: string): string[] {
      const offending: string[] = [];
      let sawRequestOverload = false;
      let m: RegExpExecArray | null;
      READ_ORG_BODY_CALL_RE.lastIndex = 0;
      while ((m = READ_ORG_BODY_CALL_RE.exec(text))) {
        const open = m.index + m[0].length - 1;
        const args = callArgs(text, open);
        if (args.length < 2) continue;
        if (REQUEST_ARG_RE.test(args[1])) {
          sawRequestOverload = true;
          continue;
        }
        if (args.length >= 3 && OPTS_REQUEST_RE.test(args[2])) continue;
        offending.push(text.slice(m.index, open + 1) + args.join(', ') + ')');
      }
      return sawRequestOverload ? [] : offending;
    }

    /** Reconoce `export const POST = handle;` / `withCron(handle)` / `withOrg(handler)`: el cuerpo real es el helper. */
    function inlineAliases(handler: Handler, content: string): string {
      const alias = /=\s*(?:\w+\()?\s*(\w+)\s*\)?\s*;?\s*$/.exec(handler.text.split('\n')[0]);
      if (!alias) return handler.text;
      const helperRe = new RegExp(`^(?:async\\s+)?function\\s+${alias[1]}\\s*\\(|^const\\s+${alias[1]}\\s*=`, 'm');
      const start = content.search(helperRe);
      if (start < 0) return handler.text;
      const rest = content.slice(start + 1);
      const next = rest.search(TOP_LEVEL_RE.source.replace('^', '\\n'));
      return handler.text + '\n' + (next >= 0 ? rest.slice(0, next) : rest);
    }

    /**
     * Métodos de escritura del archivo que incumplen: en ámbito estricto, los que
     * no tienen sesión O no llaman al punto único (salvo cron/webhook) O llaman a
     * la sobrecarga síncrona sin `{ request }` (la query quedaría sin mirar); en
     * legacy, los que leen la organización del body sin sesión en ese mismo handler.
     */
    function offendingHandlers(content: string, strict: boolean): string[] {
      const handlers = splitHandlers(content).map((h) => ({ ...h, text: inlineAliases(h, content) }));
      const helperBodies = localHelperBodies(content);
      const sessionHelpers = localHelpersMatching(content, SESSION_RE);
      const foreignHelpers = localHelpersMatching(content, FOREIGN_RE);
      const cronHelpers = localHelpersMatching(content, CRON_RE);
      const webhookHelpers = localHelpersMatching(content, WEBHOOK_RE);
      const offenders: string[] = [];

      for (const h of handlers) {
        if (!WRITE_METHODS.has(h.method)) continue;
        const hasSession = SESSION_RE.test(h.text) || usesHelper(h, sessionHelpers);
        const isCron = CRON_RE.test(h.text) || usesHelper(h, cronHelpers);
        const isWebhook = WEBHOOK_RE.test(h.text) || usesHelper(h, webhookHelpers);
        const hasForeign = FOREIGN_RE.test(h.text) || usesHelper(h, foreignHelpers);

        if (strict) {
          if (isCron || isWebhook) continue;
          // El handler más los helpers locales con `readOrgBody` que invoca:
          // la sobrecarga síncrona sin `{ request }` puede vivir en cualquiera.
          const usedHelpers = helperBodies.filter((b) => foreignHelpers.includes(b.name) && usesHelper(h, [b.name]));
          const effective = [h.text, ...usedHelpers.map((b) => b.text)].join('\n');
          const syncWithoutQuery = syncReadsWithoutQuery(effective).length > 0;
          if (!hasSession || !hasForeign || syncWithoutQuery) offenders.push(h.method);
          continue;
        }
        const usesBodyOrg = BODY_ORG_PATTERNS.some((p) => p.test(h.text));
        // Una llamada servidor a servidor con secreto fail-closed (cron, tienda
        // web → `/api/web-orders`) no tiene sesión de usuario: la organización
        // viaja en el body porque quien firma es un servidor de confianza.
        if (usesBodyOrg && !hasSession && !isCron) offenders.push(h.method);
      }
      return offenders;
    }

    const strictViolations: string[] = [];
    const strictStale: string[] = [];
    const legacyViolations: string[] = [];
    const legacyStale: string[] = [];

    beforeAll(() => {
      const apiRoot = path.join(SRC_ROOT, 'app', 'api');
      const routes = walkDir(apiRoot).filter((f) => !isExcluded(f) && /route\.ts$/.test(f));
      const strictOffenders = new Set<string>();
      const legacyOffenders = new Set<string>();

      for (const file of routes) {
        const relPath = rel(file);
        let content: string;
        try {
          content = stripAllComments(readFile(file));
        } catch (err) {
          // Archivos transitorios de otros agentes (tester r1, fallo 14): saltar, no caer.
          if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue;
          throw err;
        }
        const strict = /^app\/api\/(crm|ai-assistant)\//.test(relPath);
        // `crm/webhooks/**` no tiene sesión por diseño: la organización sale de la
        // firma (Stripe `constructEvent`, Documenso, ElevenLabs) o de la fila.
        // Que verifiquen firma lo vigila el guardarraíl 7 y la sub-parte A.
        if (/^app\/api\/crm\/webhooks\//.test(relPath)) continue;
        if (strict && reexportsHandlers(content).length > 0) strictOffenders.add(relPath);
        if (offendingHandlers(content, strict).length === 0) continue;
        (strict ? strictOffenders : legacyOffenders).add(relPath);
      }

      for (const f of strictOffenders) if (!STRICT_ALLOWLIST.has(f)) strictViolations.push(f);
      for (const f of STRICT_ALLOWLIST.keys()) if (!strictOffenders.has(f)) strictStale.push(f);
      for (const f of legacyOffenders) if (!ALLOWLIST.has(f)) legacyViolations.push(f);
      for (const f of ALLOWLIST) if (!legacyOffenders.has(f)) legacyStale.push(f);
    });

    test('todo handler de escritura de crm/** y ai-assistant/** resuelve la org por sesión Y llama a readOrgBody (403 ante org ajena, también en la query)', () => {
      if (strictViolations.length > 0) {
        console.error('handlers POST/PUT/PATCH/DELETE sin sesión, sin readOrgBody o con la sobrecarga síncrona sin { request }:\n' + strictViolations.sort().join('\n'));
      }
      expect(strictViolations.sort()).toEqual([]);
    });

    /**
     * Rutas de la pantalla del cliente remota (F3): NO tienen sesión —una
     * tableta emparejada no es un usuario— y por eso están excluidas del
     * middleware. Lo que las sostiene es que la organización sale de la FILA
     * de la terminal a la que apunta el token, nunca de la petición. Este
     * caso vigila las dos mitades: que la exclusión siga escrita en el
     * middleware y que ninguna de esas rutas lea la organización de lo que
     * llega. Si alguien retira la exclusión, la ruta deja de responder; si
     * alguien mete un organizationId del body, salta aquí.
     */
    test('las rutas sin sesión de /api/pos/display/** están excluidas del middleware y resuelven la organización desde la terminal', () => {
      const middleware = fs.readFileSync(path.join(SRC_ROOT, 'middleware.ts'), 'utf8');
      expect(middleware).toMatch(/\/api\/pos\/display\//);

      const dir = path.join(SRC_ROOT, 'app', 'api', 'pos', 'display');
      const rutas = walkDir(dir).filter((f) => f.endsWith('route.ts'));
      expect(rutas.length).toBeGreaterThanOrEqual(4); // pair, bootstrap, heartbeat, revoke

      const ofensores: string[] = [];
      for (const file of rutas) {
        const rel = path.relative(SRC_ROOT, file).split(path.sep).join('/');
        const content = fs.readFileSync(file, 'utf8');
        // /revoke sí tiene sesión (admin que desempareja): se rige por el
        // contrato normal. Las demás autentican por token.
        const conSesion = SESSION_RE.test(content);
        const tomaOrgDeLaPeticion = BODY_ORG_PATTERNS.some((re) => re.test(content));
        if (tomaOrgDeLaPeticion && !conSesion) ofensores.push(rel);
        // Sin sesión solo hay dos credenciales posibles: el token de la
        // pantalla (bootstrap, heartbeat) o el código de emparejamiento de un
        // solo uso con rate limit (pair). Cualquier otra cosa es una ruta
        // abierta detrás de la exclusión del middleware.
        // `resolveDisplayActor` (F4, `lib/pos/display/server/displayActor.ts`) es
        // la TERCERA credencial válida y no un agujero: con cabecera Bearer
        // delega en `authenticateDisplayRequest` (el mismo token de F3) y, sin
        // ella, exige `getServerOrgContext` y comprueba la terminal contra la
        // organización de la SESIÓN. En los dos caminos la organización y la
        // sucursal salen de la fila de `pos_terminals`, nunca de la petición,
        // que es justo lo que vigila este caso. Se exige el import para que el
        // nombre no pueda venir de un comentario.
        const conActor = /from '@\/lib\/pos\/display\/server\/displayActor'/.test(content) && /resolveDisplayActor\s*\(/.test(content);
        const conToken = conActor || /authenticateDisplayRequest|requireDisplayToken|displayAuth/.test(content);
        const esCanje = /\bcheckRateLimit\s*\(/.test(content) && /PAIR_RATE_LIMIT|pairing_code/.test(content);
        if (!conSesion && !conToken && !esCanje) ofensores.push(`${rel} (sin sesión, sin token y sin canje con límite)`);
      }
      expect(ofensores.sort()).toEqual([]);
    });

    test('la allow-list estricta no contiene entradas obsoletas (ya adoptaron readOrgBody)', () => {
      if (strictStale.length > 0) {
        console.error('Quitar de STRICT_ALLOWLIST (ya cumplen):\n' + strictStale.join('\n'));
      }
      expect(strictStale).toEqual([]);
    });

    test('fuera del CRM, ningún handler toma la organización del body sin sesión en ese mismo handler', () => {
      if (legacyViolations.length > 0) {
        console.error('handlers con org del body sin getServerOrgContext:\n' + legacyViolations.join('\n'));
      }
      expect(legacyViolations).toEqual([]);
    });

    test('la allow-list legacy no contiene entradas obsoletas (ya migradas)', () => {
      if (legacyStale.length > 0) {
        console.error('Quitar de ALLOWLIST (ya no usan org del body):\n' + legacyStale.join('\n'));
      }
      expect(legacyStale).toEqual([]);
    });

    test('el divisor por handler distingue un POST cron de un GET con sesión en el mismo archivo (fallo 6 del tester r1)', () => {
      const sample = [
        "export async function POST(request: Request) {",
        "  verifyCronSecret(request);",
        "  const body = await request.json();",
        "  const org = body.organization_id;",
        "  return Response.json({ org });",
        "}",
        "",
        "export async function GET() {",
        "  const ctx = await getServerOrgContext();",
        "  return Response.json({ ctx });",
        "}",
      ].join('\n');
      const handlers = splitHandlers(sample);
      expect(handlers.map((h) => h.method)).toEqual(['POST', 'GET']);
      expect(SESSION_RE.test(handlers[0].text)).toBe(false);
      expect(CRON_RE.test(handlers[0].text)).toBe(true);
      expect(SESSION_RE.test(handlers[1].text)).toBe(true);
    });

    test('un helper local declarado antes de los handlers no «presta» su readOrgBody: el DELETE sin llamada propia es ofensor (tester r2 fallo 2, M18)', () => {
      const sample = [
        "function fail(msg: string) {",
        "  return Response.json({ error: msg }, { status: 400 });",
        "}",
        "",
        "export async function POST(request: Request) {",
        "  const ctx = await getServerOrgContext(request);",
        "  const body = await readOrgBody(ctx, request);",
        "  if (!body.name) return fail('name');",
        "  return Response.json({ ok: true });",
        "}",
        "",
        "export async function DELETE(request: Request) {",
        "  const ctx = await getServerOrgContext(request);",
        "  if (!ctx) return fail('ctx');",
        "  return Response.json({ ok: true });",
        "}",
      ].join('\n');
      // `fail` termina en la siguiente línea de nivel superior: NO contiene el readOrgBody del POST.
      expect(localHelpersMatching(sample, FOREIGN_RE)).toEqual([]);
      expect(offendingHandlers(sample, true)).toEqual(['DELETE']);
      // Y un helper que SÍ llama al punto único sigue cubriendo a quien lo invoca
      // (con `{ request }`: desde la deuda C, la síncrona sin la opción es ofensora).
      const viaHelper = sample.replace("function fail(msg: string) {", "function fail(msg: string) {\n  readOrgBody(ctx, msg, { request });");
      expect(localHelpersMatching(viaHelper, FOREIGN_RE)).toEqual(['fail']);
      expect(offendingHandlers(viaHelper, true)).toEqual([]);
    });

    test('mencionar isPlaceholderCredential( no exime del contrato: no es una verificación de firma (tester r2, M17)', () => {
      const sample = [
        "export async function POST(request: Request) {",
        "  const ctx = await getServerOrgContext(request);",
        "  if (isPlaceholderCredential('x')) return Response.json({}, { status: 500 });",
        "  return Response.json({ ok: true });",
        "}",
      ].join('\n');
      expect(offendingHandlers(sample, true)).toEqual(['POST']);
      expect(offendingHandlers(sample.replace("getServerOrgContext(request);", "getServerOrgContext(request);\n  await readOrgBody(ctx, request);"), true)).toEqual([]);
    });

    test('la sobrecarga síncrona readOrgBody(ctx, body) sin { request } no ve la query: ofensor en ámbito estricto (deuda C de F0-SEC)', () => {
      const sample = [
        "export async function POST(request: NextRequest) {",
        "  const ctx = await getServerOrgContext(request);",
        "  const body = await request.json().catch(() => null);",
        "  readOrgBody(ctx, body);",
        "  return Response.json({ ok: true });",
        "}",
        "",
        "export async function PATCH(request: NextRequest) {",
        "  const ctx = await getServerOrgContext(request);",
        "  const parsed = schema.safeParse(readOrgBody(ctx, await request.json().catch(() => null), { request }));",
        "  return Response.json({ ok: parsed.success });",
        "}",
        "",
        "export async function PUT(request: NextRequest) {",
        "  const ctx = await getServerOrgContext(request);",
        "  const form = readOrgBody(ctx, await request.formData(), { route: 'x', request: request });",
        "  return Response.json({ ok: !!form });",
        "}",
        "",
        "export async function DELETE(request: NextRequest) {",
        "  const ctx = await getServerOrgContext(request);",
        "  await readOrgBody(ctx, request);",
        "  readOrgBody(ctx, { a: 1 });",
        "  return Response.json({ ok: true });",
        "}",
      ].join('\n');
      // POST: sin `{ request }` → ofensor. PATCH y PUT: con la opción (sola o tras
      // `route`) → cumplen. DELETE: la síncrona sin opción queda cubierta por la
      // llamada con la Request del mismo handler.
      expect(syncReadsWithoutQuery(sample.split('\n\n')[0])).toEqual(['readOrgBody(ctx, body)']);
      expect(offendingHandlers(sample, true)).toEqual(['POST']);
      expect(offendingHandlers(sample.replace('readOrgBody(ctx, body);', 'readOrgBody(ctx, body, { request });'), true)).toEqual([]);
      // Fuera del ámbito estricto no aplica (legacy solo mira org-del-body sin sesión).
      expect(offendingHandlers(sample, false)).toEqual([]);
      // Un helper local que llama a la síncrona sin `{ request }` contagia al handler que lo usa.
      const viaHelper = [
        "function guard(ctx: OrgBodyContext, raw: unknown) {",
        "  return readOrgBody(ctx, raw);",
        "}",
        "",
        "export async function POST(request: NextRequest) {",
        "  const ctx = await getServerOrgContext(request);",
        "  const body = guard(ctx, await request.json().catch(() => null));",
        "  return Response.json({ ok: !!body });",
        "}",
      ].join('\n');
      expect(offendingHandlers(viaHelper, true)).toEqual(['POST']);
      expect(offendingHandlers(viaHelper.replace('readOrgBody(ctx, raw)', 'readOrgBody(ctx, raw, { request })'), true)).toEqual([]);
      // La genérica y el alias `req` también se reconocen.
      expect(syncReadsWithoutQuery("readOrgBody<Body>(ctx, parsed)")).toEqual(['readOrgBody<Body>(ctx, parsed)']);
      expect(syncReadsWithoutQuery("await readOrgBody(ctx, req); readOrgBody(ctx, parsed)")).toEqual([]);
      expect(syncReadsWithoutQuery("readOrgBody(ctx, parsed, { request: req })")).toEqual([]);
    });

    test('una reexportación de handler oculta el cuerpo al guardarraíl: prohibida en ámbito estricto salvo hacia crm/webhooks/ (tester r3, G7b)', () => {
      expect(reexportsHandlers("export { POST } from '../otra/route';")).toEqual(['../otra/route']);
      expect(reexportsHandlers("export { handler as DELETE, GET } from '@/app/api/crm/x/route';")).toEqual(['@/app/api/crm/x/route']);
      expect(reexportsHandlers("export { POST } from '@/app/api/crm/webhooks/stripe/route';")).toEqual([]);
      expect(reexportsHandlers("export { dynamic } from './config';")).toEqual([]);
      expect(reexportsHandlers("export async function POST(request: Request) { return Response.json({}); }")).toEqual([]);
    });
  });

  // === Caso 6: cliente browser en código de servidor ===
  describe('6. Código server no importa @/lib/supabase/config', () => {
    /**
     * Deuda legacy conocida (servicios que hoy se usan desde cliente Y servidor
     * con el cliente browser). Cada fase que los toque debe migrarlos a
     * `getServiceClient()` o inyección de cliente y quitarlos de aquí.
     */
    const ALLOWLIST = new Set<string>([
      'lib/services/crm/commercialMetricsService.ts',
      'lib/services/crm/commissionService.ts',
      'lib/services/crm/crmIntegrations.ts',
      'lib/services/crm/discoveryTemplateService.ts',
      'lib/services/crm/expansionService.ts',
      'lib/services/crm/followupService.ts',
      'lib/services/crm/healthScoreService.ts',
      'lib/services/crm/inventoryCrmLink.ts',
      'lib/services/crm/leadCaptureService.ts',
      'lib/services/crm/lossReasonsService.ts',
      'lib/services/crm/pipelineSeedService.ts',
      'lib/services/crm/pmsCrmLink.ts',
      'lib/services/crm/posCrmLink.ts',
      'lib/services/crm/proposalService.ts',
      'lib/services/crm/renewalService.ts',
      'lib/services/crm/scoringService.ts',
      'lib/services/crm/stageGateService.ts',
      'lib/services/crm/verticalsService.ts',
      'lib/services/integrations/mercadopago/mercadopagoService.ts',
      'lib/services/integrations/meta/metaMarketingService.ts',
      'lib/services/integrations/paypal/paypalService.ts',
      'lib/services/integrations/payu/payuService.ts',
      'lib/services/integrations/sendgrid/sendgridService.ts',
      'lib/services/integrations/stripe/stripeClientService.ts',
      'lib/services/integrations/tiktok/tiktokMarketingService.ts',
      'lib/services/integrations/tripadvisor/tripadvisorLinkService.ts',
      'lib/services/integrations/whatsapp/whatsappClientService.ts',
      'lib/services/integrations/whatsapp/whatsappSyncService.ts',
      'lib/services/integrations/wompi/wompiService.ts',
      'lib/services/notificationService.ts', // cliente inyectable; default browser para UI
    ]);

    const SERVER_SCOPES = [
      path.join(SRC_ROOT, 'app', 'api'),
      path.join(SRC_ROOT, 'lib', 'services', 'integrations'),
      path.join(SRC_ROOT, 'lib', 'services', 'crm'),
      path.join(SRC_ROOT, 'lib', 'jobs'),
      path.join(SRC_ROOT, 'lib', 'security'),
    ];
    const SINGLE_FILES = [
      path.join(SRC_ROOT, 'lib', 'services', 'notificationService.ts'),
      path.join(SRC_ROOT, 'lib', 'utils', 'orgContext.ts'),
      // GO Assistant F0 (C4): `aiActionsService` importaba el cliente browser y
      // se ejecutaba dentro de un route handler, sin sesión y con la clave
      // anónima. Ahora recibe el cliente de sesión por parámetro.
      path.join(SRC_ROOT, 'lib', 'services', 'aiActionsService.ts'),
      path.join(SRC_ROOT, 'lib', 'services', 'aiAssistantService.ts'),
      path.join(REPO_ROOT, 'ws-server.ts'),
    ];

    const violations: string[] = [];
    const staleAllowlist: string[] = [];

    beforeAll(() => {
      const files = [...SERVER_SCOPES.flatMap((d) => walkDir(d)), ...SINGLE_FILES.filter((f) => fs.existsSync(f))]
        .filter((f) => !isExcluded(f));
      const offenders = new Set<string>();
      for (const file of files) {
        const content = stripAllComments(readFile(file));
        if (/from\s+['"]@\/lib\/supabase\/config['"]/.test(content)) {
          offenders.add(rel(file));
        }
      }
      for (const f of offenders) if (!ALLOWLIST.has(f)) violations.push(f);
      for (const f of ALLOWLIST) if (!offenders.has(f)) staleAllowlist.push(f);
    });

    test('ningún archivo de servidor (fuera de la allow-list) importa el cliente browser', () => {
      if (violations.length > 0) {
        console.error('Imports de @/lib/supabase/config en código server:\n' + violations.join('\n'));
      }
      expect(violations).toEqual([]);
    });

    test('la allow-list no contiene entradas obsoletas', () => {
      if (staleAllowlist.length > 0) {
        console.error('Quitar de ALLOWLIST (ya migrados):\n' + staleAllowlist.join('\n'));
      }
      expect(staleAllowlist).toEqual([]);
    });
  });

  // === Caso 7: webhooks verifican firma ===
  describe('7. Rutas webhook importan verify* de webhookSignatures', () => {
    const WEBHOOK_SCOPES = [
      path.join(SRC_ROOT, 'app', 'api', 'voice'),
      path.join(SRC_ROOT, 'app', 'api', 'integrations', 'twilio'),
      path.join(SRC_ROOT, 'app', 'api', 'integrations', 'whatsapp', 'webhook'),
      path.join(SRC_ROOT, 'app', 'api', 'email', 'webhook'),
      path.join(SRC_ROOT, 'app', 'api', 'webhooks'),
    ];
    /** Verifican firma con otro helper (documentado). */
    const ALLOWLIST = new Map<string, string>([
      ['app/api/webhooks/facebook/[channelId]/route.ts', 'metaMessagingService.verifySignature (X-Hub-Signature-256)'],
      ['app/api/webhooks/instagram/[channelId]/route.ts', 'metaMessagingService.verifySignature (X-Hub-Signature-256)'],
      ['app/api/email/webhook/route.ts', 'verifyResendWebhook se llama dentro de crm/email/webhookService.ts (F7), no en la ruta; la ruta solo importa webhookErrorResponse/WebhookError'],
    ]);

    const violations: string[] = [];

    beforeAll(() => {
      const routes = WEBHOOK_SCOPES.flatMap((d) => walkDir(d)).filter((f) => !isExcluded(f) && /route\.ts$/.test(f));
      for (const file of routes) {
        const r = rel(file);
        if (ALLOWLIST.has(r)) continue;
        const content = stripAllComments(readFile(file));
        const importsVerify = /from\s+['"]@\/lib\/security\/webhookSignatures['"]/.test(content) &&
          /\b(verifyTwilioWebhook|verifyTwilioRequest|verifyMetaSignature|verifyResendWebhook|verifyCronSecret)\b/.test(content);
        const isSessionRoute = /getServerOrgContext|withOrg\(/.test(content);
        if (!importsVerify && !isSessionRoute) violations.push(r);
      }
    });

    test('todo webhook verifica firma (fail-closed) o es ruta de sesión', () => {
      if (violations.length > 0) {
        console.error('Rutas webhook sin verify*:\n' + violations.join('\n'));
      }
      expect(violations).toEqual([]);
    });
  });

  // === Caso 8: comm_settings .limit(1).single() fuera de orgContext ===
  describe('8. Sin .from(comm_settings).limit(1).single() (fallback "primera org")', () => {
    const violations: string[] = [];

    beforeAll(() => {
      const files = walkDir(SRC_ROOT).filter((f) => !isExcluded(f));
      // Sin flag `s`: el target del proyecto es es2017 (TS1501). `[\s\S]` cubre saltos de línea.
      //
      // FALSO POSITIVO CORREGIDO (2026-09-09): con `[\s\S]*?` el patrón saltaba de
      // una consulta a otra y marcaba un archivo por tener un `.from('comm_settings')`
      // correcto (filtrado por organización) y, cientos de líneas más abajo, un
      // `.limit(1)` y un `.single()` de consultas distintas. Le ocurrió a
      // `voiceAgentService.ts`, cuya consulta sí filtra por `organization_id`.
      // El encadenamiento que se persigue vive en UNA sola sentencia, así que el
      // comodín se acota a "sin punto y coma en medio".
      const pattern = /\.from\(\s*['"]comm_settings['"]\s*\)[^;]*?\.limit\(\s*1\s*\)[^;]*?\.single\(\)/;
      for (const file of files) {
        if (rel(file) === 'lib/utils/orgContext.ts') continue;
        const content = stripAllComments(readFile(file));
        if (pattern.test(content)) violations.push(rel(file));
      }
      const ws = path.join(REPO_ROOT, 'ws-server.ts');
      if (fs.existsSync(ws) && pattern.test(stripAllComments(readFile(ws)))) violations.push('ws-server.ts');
    });

    test('ningún archivo elige una comm_settings arbitraria', () => {
      if (violations.length > 0) {
        console.error('Fallback "primera org activa" detectado:\n' + violations.join('\n'));
      }
      expect(violations).toEqual([]);
    });
  });

  // === Caso 9: enums.ts sincronizado con los CHECK de BD ===
  describe('9. enums.ts coincide con el snapshot de CHECKs de BD', () => {
    const fixturePath = path.join(SRC_ROOT, 'lib', 'crm', '__fixtures__', 'db-checks.json');
    const fixture = JSON.parse(readFile(fixturePath)) as {
      checks: Record<string, string[]>;
      planned_extras?: Record<string, string[] | string>;
    };

    test('el fixture existe y tiene checks', () => {
      expect(Object.keys(fixture.checks).length).toBeGreaterThan(10);
    });

    for (const [key, dbValues] of Object.entries(fixture.checks)) {
      test(`${key}: enums.ts contiene exactamente los valores del CHECK`, () => {
        const enumValues = DB_CHECK_ENUMS[key];
        expect(enumValues).toBeDefined();
        const planned = Array.isArray(fixture.planned_extras?.[key]) ? (fixture.planned_extras![key] as string[]) : [];
        const missingInEnums = dbValues.filter((v) => !enumValues.includes(v));
        const extraInEnums = enumValues.filter((v) => !dbValues.includes(v) && !planned.includes(v));
        expect({ missingInEnums, extraInEnums }).toEqual({ missingInEnums: [], extraInEnums: [] });
      });
    }

    test('todo enum de DB_CHECK_ENUMS tiene su CHECK en el fixture', () => {
      const missing = Object.keys(DB_CHECK_ENUMS).filter((k) => !fixture.checks[k]);
      expect(missing).toEqual([]);
    });
  });
  // === Caso 11: GO Assistant — todo endpoint exige sesión + org ===
  //
  // `execute-action/route.ts` era el ÚNICO endpoint de `ai-assistant/` sin
  // `getServerOrgContext()`: tomaba del body la organización a la que escribir
  // (`action.organizationId`), el rol con el que autorizarse (`action.userRole`)
  // y si la acción ya estaba confirmada (`action.status`). Un POST sin sesión
  // escribía en la base de cualquier tenant.
  //
  // El caso 5 no lo cazaba: sus patrones buscan `body.organizationId` y
  // desestructuraciones de `request.json()`, y aquí el org venía anidado dentro
  // de `action`. Esta guarda es por ruta, no por patrón de acceso: si el archivo
  // existe bajo `ai-assistant/`, tiene que autenticar. Sin allow-list.
  describe('11. GO Assistant: todo route.ts de ai-assistant autentica', () => {
    const violations: string[] = [];

    beforeAll(() => {
      const routes = walkDir(path.join(SRC_ROOT, 'app', 'api', 'ai-assistant')).filter(
        (f) => !isExcluded(f) && /route\.ts$/.test(f)
      );
      for (const file of routes) {
        const content = stripAllComments(readFile(file));
        if (!/getServerOrgContext|withOrg\(/.test(content)) violations.push(rel(file));
      }
    });

    test('ningún endpoint del asistente responde sin sesión ni organización', () => {
      if (violations.length > 0) {
        console.error('Endpoints de ai-assistant sin getServerOrgContext:\n' + violations.join('\n'));
      }
      expect(violations).toEqual([]);
    });
  });

  // === Caso 12: GO Assistant — el rol no viaja del cliente al servidor ===
  //
  // C2: el rol efectivo se calculaba en el navegador con
  // `context.userRole.toLowerCase().includes('admin')` — un rol llamado
  // "Auxiliar administrativo" era admin — y viajaba en el body hasta el
  // ejecutor. Los permisos se resuelven ahora en el servidor
  // (`getAssistantCapabilities` + `evaluateAction`).
  describe('12. GO Assistant: el rol no se deriva del nombre en el cliente', () => {
    const violations: string[] = [];

    beforeAll(() => {
      const scopes = [
        path.join(SRC_ROOT, 'app', 'api', 'ai-assistant'),
        path.join(SRC_ROOT, 'lib', 'ai'),
        path.join(SRC_ROOT, 'components', 'app-layout', 'Header'),
      ];
      const files = scopes.flatMap((d) => walkDir(d)).filter((f) => !isExcluded(f));
      // "el rol contiene la subcadena admin" en cualquiera de sus formas.
      const pattern = /userRole[^\n;]*\.(includes|indexOf|match|startsWith)\s*\(/;
      for (const file of files) {
        const content = stripAllComments(readFile(file));
        if (pattern.test(content)) violations.push(rel(file));
      }
    });

    test('nadie infiere permisos del NOMBRE del rol', () => {
      if (violations.length > 0) {
        console.error('Rol inferido por subcadena:\n' + violations.join('\n'));
      }
      expect(violations).toEqual([]);
    });
  });

  // === Caso 13: GO Assistant — lista negra de acciones (§9.4) ===
  describe('13. GO Assistant: el catálogo no registra acciones prohibidas', () => {
    test('ninguna acción del catálogo está en la lista negra', () => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { ALL_ACTION_TYPES, FORBIDDEN_ACTIONS } = require('@/lib/ai/assistant/actionCatalog');
      const forbidden = new Set<string>(FORBIDDEN_ACTIONS);
      const offenders = (ALL_ACTION_TYPES as string[]).filter((t) => forbidden.has(t));
      expect(offenders).toEqual([]);
    });

    test('la lista negra cubre organización, roles, plan y credenciales', () => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { FORBIDDEN_ACTIONS } = require('@/lib/ai/assistant/actionCatalog');
      const list = FORBIDDEN_ACTIONS as string[];
      for (const must of [
        'delete_organization',
        'change_user_role',
        'update_subscription',
        'read_provider_credentials',
        'execute_sql',
      ]) {
        expect(list).toContain(must);
      }
    });
  });

  // === Caso 14: GO Assistant — nada escribe en tablas inexistentes (C3) ===
  //
  // El ejecutor escribía en `inventory`, `orders` y `order_items`, que no
  // existen en esta base (el stock vive en `stock_levels`, las ventas en
  // `sales`/`sale_items`), y en `products.price` / `products.cost` /
  // `products.is_active`, columnas que tampoco existen.
  describe('14. GO Assistant: sin tablas ni columnas fantasma', () => {
    const violations: string[] = [];

    beforeAll(() => {
      const scopes = [
        path.join(SRC_ROOT, 'app', 'api', 'ai-assistant'),
        path.join(SRC_ROOT, 'lib', 'ai'),
      ];
      const files = [
        ...scopes.flatMap((d) => walkDir(d)),
        path.join(SRC_ROOT, 'lib', 'services', 'aiActionsService.ts'),
      ].filter((f) => fs.existsSync(f) && !isExcluded(f));

      const ghostTables = ['inventory', 'orders', 'order_items'];
      for (const file of files) {
        const content = stripAllComments(readFile(file));
        for (const table of ghostTables) {
          if (new RegExp(`\\.from\\(\\s*['"]${table}['"]`).test(content)) {
            violations.push(`${rel(file)}: .from('${table}') — esa tabla no existe`);
          }
        }
      }
    });

    test('el asistente no consulta tablas que no existen', () => {
      if (violations.length > 0) {
        console.error('Tablas fantasma en el asistente:\n' + violations.join('\n'));
      }
      expect(violations).toEqual([]);
    });
  });

  describe('10. Ningún reembolso de créditos ignora su resultado', () => {
    // `refundAiCredits` devuelve `false` cuando la RPC rechaza, y NO lanza: lanzar
    // dentro del catch que atiende un fallo del proveedor enmascararía el error
    // original, que es lo que el llamador necesita. El precio de esa decisión es
    // que el booleano se puede ignorar, y en F4 se olvidó mirar DOS veces
    // (tester r3 fallo N1, tester r4 §2): la organización pagaba, el proveedor
    // fallaba, el reembolso se rechazaba y no quedaba rastro de la deuda.
    // Esta guarda cierra la reincidencia: en producción, toda llamada debe
    // asignar el resultado (`const ok = await …` / `x = await …`) para poder
    // comprobarlo. Sugerida por el tester de F4 en la ronda 4.
    test('toda llamada en producción asigna el valor devuelto', () => {
      const offenders = walkDir(SRC_ROOT)
        .filter((f) => !isExcluded(f) && /\.tsx?$/.test(f))
        .filter((f) => !f.includes('aiCostService')) // define la función
        .flatMap((file) => {
          const rel = path.relative(SRC_ROOT, file).split(path.sep).join('/');
          return readFile(file)
            .split(/\r?\n/)
            .map((line, i) => ({ line: line.trim(), n: i + 1 }))
            .filter(({ line }) => /(?:await\s+)?refundAiCredits\s*\(/.test(line))
            // Se exige que la línea de la llamada guarde el resultado.
            .filter(({ line }) => !/(?:const|let|var|return)\s|^\w[\w.]*\s*=|=\s*(?:await\s+)?refundAiCredits/.test(line))
            .map(({ n }) => `${rel}:${n}`);
        });
      expect(offenders).toEqual([]);
    });
  });

  // === Caso 15: app_branch_access — propiedades de seguridad (F-08) ===
  //
  // app_branch_access se ejecuta en una política RESTRICTIVE sobre 19 tablas.
  // Tres versiones se aplicaron en dos días; la v1 tenia un bug de fuga
  // entre organizaciones. Estos tests verifican que la migración SQL contiene
  // las cuatro propiedades de seguridad que la función debe tener:
  //
  // 1. (2) acotada por organización (ser admin de la org A no abre la org B)
  // 2. (3) filtra por is_active (miembro desactivado sin acceso)
  // 3. (4) acotada por organización + membresía verificada
  // 4. STABLE (para que Postgres pueda cachear por sentencia)
  describe('15. app_branch_access: propiedades de seguridad de la migración', () => {
    const migrationPath = path.join(
      REPO_ROOT, 'supabase', 'migrations',
      '20260910160100_f08_fix_app_branch_access.sql'
    );
    let sql = '';

    beforeAll(() => {
      expect(fs.existsSync(migrationPath)).toBe(true);
      sql = readFile(migrationPath);
    });

    test('la migración existe', () => {
      expect(sql.length).toBeGreaterThan(0);
    });

    test('(2) está acotada por organización dueña del branch', () => {
      // La cláusula (2) debe verificar om.organization_id contra la org del branch
      expect(sql).toMatch(/om\.organization_id\s*=\s*\(\s*SELECT\s+b\.organization_id\s+FROM\s+branches\s+b\s+WHERE\s+b\.id\s*=\s*p_branch_id\s*\)/);
    });

    test('(2) filtra por is_active', () => {
      // Debe haber un om.is_active = true antes de la cláusula (3)
      expect(sql).toMatch(/om\.is_active\s*=\s*true/);
    });

    test('(3) filtra por is_active', () => {
      // La cláusula (3) debe tener om.is_active = true
      // Buscar el segundo occurrence de is_active = true (en la cláusula 3)
      const matches = sql.match(/om\.is_active\s*=\s*true/g);
      expect(matches).not.toBeNull();
      expect(matches!.length).toBeGreaterThanOrEqual(3); // (2), (3) y (4)
    });

    test('(4) verifica membresía en la org antes de aplicar sin restricción', () => {
      // (4) debe tener EXISTS en organization_members para la org del branch
      // Y NOT EXISTS en member_branches para esa misma org
      expect(sql).toMatch(/--\s*\(4\)[\s\S]*OR\s*\(\s*EXISTS\s*\(\s*SELECT\s+1\s+FROM\s+organization_members\s+om/);
      expect(sql).toMatch(/AND\s+NOT\s+EXISTS\s*\(\s*SELECT\s+1\s+FROM\s+member_branches\s+mb/);
    });

    test('(4) acota NOT EXISTS por organización', () => {
      // El NOT EXISTS de (4) debe filtrar por b.organization_id = org del branch
      expect(sql).toMatch(/b\.organization_id\s*=\s*\(\s*SELECT\s+b2\.organization_id\s+FROM\s+branches\s+b2/);
    });

    test('la función es STABLE', () => {
      expect(sql).toMatch(/STABLE/);
    });

    test('la función es SECURITY DEFINER', () => {
      expect(sql).toMatch(/SECURITY\s+DEFINER/);
    });

    test('no falta is_active en ninguna cláusula con EXISTS', () => {
      // Cada EXISTS que toca organization_members debe filtrar is_active
      const omBlocks = sql.split('FROM organization_members');
      // El primer elemento es el prefijo; los demás son bloques que siguen a FROM organization_members
      for (let i = 1; i < omBlocks.length; i++) {
        const block = omBlocks[i].substring(0, 200);
        expect(block).toMatch(/is_active\s*=\s*true/);
      }
    });
  });

  describe('Carga de páginas tolerante a solicitudes bloqueadas', () => {
    const supabaseConfig = readFile(path.join(SRC_ROOT, 'lib', 'supabase', 'config.ts'));
    const subscriptionGuard = readFile(path.join(SRC_ROOT, 'lib', 'hooks', 'useSubscriptionGuard.ts'));
    const inicio = readFile(path.join(SRC_ROOT, 'app', 'app', 'inicio', 'page.tsx'));
    // Tanda 4 del inicio (2026-09-30): la grilla vieja `DashboardKPIs` salió
    // del inicio (Figma 445:137185); cada bloque lee su ruta /api/inicio/* y
    // la actividad pagina de 4 en 4 en el servidor.
    const actividad = readFile(path.join(SRC_ROOT, 'components', 'inicio', 'ActividadReciente.tsx'));

    test('datos y refresh tienen timeout sin cancelar el resto de auth', () => {
      expect(supabaseConfig).toContain('const DATA_REQUEST_TIMEOUT_MS = 15_000;');
      expect(supabaseConfig).toContain('const DATA_WRITE_TIMEOUT_MS = 45_000;');
      expect(supabaseConfig).toContain('const TOKEN_REFRESH_TIMEOUT_MS = 40_000;');
      expect(supabaseConfig).toContain("const isDataRequest = urlString.includes('/rest/v1/');");
      expect(supabaseConfig).toContain("const isTokenRefreshRequest = isAuthRequest && urlString.includes('grant_type=refresh_token');");
      expect(supabaseConfig).toContain('const controller = (useOfflineLogic || isDataRequest || isTokenRefreshRequest) ? new AbortController() : null;');
      expect(supabaseConfig).toContain('isWriteRequest');
      expect(supabaseConfig).toContain('isWriteRequest ? DATA_WRITE_TIMEOUT_MS : DATA_REQUEST_TIMEOUT_MS');
    });

    test('el timeout de suscripción habilita la página sin lanzar un error', () => {
      expect(subscriptionGuard).not.toContain('SUBSCRIPTION_CHECK_TIMEOUT');
      expect(subscriptionGuard).toContain('new Promise<null>((resolve)');
      expect(subscriptionGuard).toContain('if (!results)');
    });

    test('el inicio espera sucursal y permisos antes de consultar el dashboard', () => {
      expect(inicio).toContain('const { branchFilter, isLoading: branchLoading } = useBranch();');
      expect(inicio).toContain('const { context: permContext, resolvedOrganizationId } = usePermissionContext(organization?.id);');
      // La espera de permisos pasa por `rolResuelto` y no por `permissionsLoading`
      // directo: usePermissionContext recarga el contexto en SIGNED_IN /
      // TOKEN_REFRESHED y ese flip true→false volvía a disparar loadData con
      // skeleton (2026-09-14: "el skeleton se dispara dos veces"). Y se resuelve
      // solo cuando el contexto cargado es de ESTA organización
      // (resolvedOrganizationId), no con `!loading` a secas.
      expect(inicio).toContain('const rolResuelto = !!organization && resolvedOrganizationId === organization.id;');
      // Ya no hay un `loadData` en la página: los bloques del panel no se
      // montan (y no consultan) hasta tener organización, sucursal y rol.
      expect(inicio).toContain('const puedeConsultar = !!organization?.id && !branchLoading && rolResuelto && canSeeFinancialDashboard;');
      expect(inicio).toContain('!puedeConsultar ? (');
    });

    test('el inicio no elige panel (empleado/financiero) hasta resolver el rol', () => {
      // Con permContext aún null, canSeeFinancialDashboard es false y a un
      // administrador se le pintaba primero el panel de empleado.
      expect(inicio).toContain('{!rolResuelto ? (');
      expect(inicio).toContain(') : canSeeFinancialDashboard ? (');
    });

    test('el inicio limita la carga inicial a cuatro skeletons', () => {
      expect(inicio).not.toContain('Array.from({ length: 10 })');
      expect(inicio).not.toContain('Array.from({ length: 8 })');
      expect(actividad).toContain('Array.from({ length: TAMANO_ACTIVIDAD })');
    });
  });

  // === Automatizaciones (rediseño UX, rondas 3-4): lo que el tester vio romperse ===
  // Regla (ronda 4): un guardarraíl que se rompe con un reformateo es peor que
  // ninguno. La conducta se prueba EJECUTADA en ruleMutations.test.ts y
  // ruleEditorModel.test.ts; aquí solo queda el cableado, con regex que
  // toleran espacios, paréntesis, llaves y constantes intermedias.
  //
  // 2026-11-15 (Figma CRM 1373:17 / 1375:17): el editor dejó de ser una hoja
  // lateral y pasó a página completa (`RuleBuilderPage`, rutas `nueva` y
  // `[id]`), y el estado vacío ofrece plantillas probadas en lugar del
  // ejemplo. R-1 (foco al cerrar la hoja) ya no aplica: no hay hoja que cierre;
  // «Nueva regla» es un enlace a la ruta `nueva`. R-3 pasa a vigilar que las
  // plantillas nacen PAUSADAS. R-4 y R-5 siguen, sobre los archivos nuevos.
  describe('Automatizaciones: estado tras una mutación y foco tras cerrar', () => {
    const dir = path.join(SRC_ROOT, 'components', 'crm', 'automatizaciones');
    const hook = readFile(path.join(dir, 'useAutomationRules.ts'));
    const page = readFile(path.join(dir, 'AutomatizacionesPage.tsx'));
    const builder = readFile(path.join(dir, 'RuleBuilderPage.tsx'));
    const bloques = readFile(path.join(dir, 'BloquesConstructor.tsx'));

    // R-5: el bloque del disparador avisa del evento mudo sobre el formulario cargado.
    const MUTED = /mutedEvent\s*\(\s*form\s*\)/;
    // R-2 / M26: el hook no hace red ni estado por su cuenta; todo pasa por
    // ruleMutations (PATCH OK + GET 500, esqueleto solo en la primera carga…).
    const DIRECT_FETCH = /\bfetch\s*\(/;
    const OWN_STATE = /\b(useState|useRef)\s*\(/;
    const REDUCER = /useReducer\s*\(\s*applyMutation\b/;

    test('R-2/M26: el hook delega en ruleMutations (probado ejecutado) y no reimplementa red ni estado', () => {
      expect(hook).toMatch(REDUCER);
      expect(hook).not.toMatch(DIRECT_FETCH);
      expect(hook).not.toMatch(OWN_STATE);
      expect(hook.match(/\brunMutation\s*\(/g)?.length ?? 0).toBeGreaterThanOrEqual(3);
      expect(hook).not.toMatch(/\bviewOf\b|\bupsertRule\b|\bwithoutRule\b/);
    });

    test('R-2: el aviso de recarga fallida dice que se muestra la última lista conocida', () => {
      // El texto vive en messages (i18n): la página usa la clave cuando ya hubo
      // una carga buena, y la clave en español conserva la frase exigida.
      expect(page).toMatch(/error\s*&&\s*loaded[\s\S]{0,400}automatizacionesPage\.muestraUltimaListaConocida/);
      const es = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'messages', 'es.json'), 'utf8'));
      expect(es.crm.automatizaciones.automatizacionesPage.muestraUltimaListaConocida).toContain('Se muestra la última lista conocida');
    });

    test('R-1 (página): «Nueva regla» lleva a la ruta del constructor, que guarda por ruleMutations', () => {
      expect(page).toMatch(/href=\{`\$\{BASE\}\/nueva`\}/);
      expect(builder).toMatch(/\bsaveRule\s*\(\s*browserFetch\b/);
      expect(builder).not.toMatch(DIRECT_FETCH);
    });

    test('R-3: las plantillas del estado vacío nacen pausadas y con su template_key', () => {
      const plantillas = fs.readFileSync(path.join(SRC_ROOT, 'lib', 'services', 'crm', 'automation', 'ruleTemplates.ts'), 'utf8');
      expect(plantillas).toMatch(/is_active:\s*false/);
      expect(plantillas).toMatch(/template_key:\s*clave/);
      expect(page).toMatch(/<TarjetasPlantillaRegla\b/);
    });

    test('R-5: el bloque del disparador avisa del evento mudo sobre el formulario cargado (mutedEvent)', () => {
      expect(bloques).toMatch(MUTED);
    });

    test('R-4: sin requestAnimationFrame para mover el foco (con la ventana ocluida no dispara)', () => {
      for (const [f, src] of [['RuleBuilderPage.tsx', builder], ['BloquesConstructor.tsx', bloques]] as const) {
        expect({ f, raf: /requestAnimationFrame\s*\(/.test(src) }).toEqual({ f, raf: false });
      }
    });

    test('los guardarraíles de cadena toleran un reformateo (prettier): los rojos falsos de la ronda 3 son verdes', () => {
      const reformatted = [
        'setRules(prev => upsertRule(prev, row))',
        'if (!loadedOnce.current) {\n  setLoading(true);\n}',
        'const muted = mutedEvent( form );',
      ];
      expect(reformatted.filter((s) => DIRECT_FETCH.test(s) || OWN_STATE.test(s))).toEqual([]);
      expect(reformatted[2]).toMatch(MUTED);
    });
  });

  // === Pantalla del cliente: los totales llevan el id del carrito ===
  // Bug visto en el escritorio 0.2.1 (2026-09-16): al completar una venta el
  // POS elimina el carrito cobrado y activa el siguiente. `handleTotalsChange`
  // de CartView cambia de identidad (depende de cart.id) y el efecto de
  // TaxSummary reenvía sus totales VIEJOS con el id NUEVO; el emisor confía en
  // el id y la pantalla mostraba «TOTAL $ 12.750» sobre un carrito de $ 0.
  // Corrección vigente: el resumen calcula en el mismo render
  // (`calcularLineaDelCarrito`), etiqueta el resultado con el carrito y la
  // firma de líneas, y CartView ignora totales de otro carrito. El cálculo
  // asíncrono que había que cancelar ya no existe: no puede llegar tarde
  // con el id del carrito nuevo y las cifras del anterior.
  describe('Pantalla del cliente: TaxSummary etiqueta los totales con su carrito y CartView los filtra', () => {
    const taxSummary = readFile(path.join(SRC_ROOT, 'components', 'pos', 'TaxSummary.tsx'));
    const cartView = readFile(path.join(SRC_ROOT, 'components', 'pos', 'CartView.tsx'));

    test('TaxSummary: onTotalsChange lleva cartId y el cálculo es el del render actual', () => {
      expect(taxSummary).toMatch(/onTotalsChange\?\s*:\s*\(totals:\s*\{[^}]*cartId:\s*string[^}]*\}\)\s*=>\s*void/);
      expect(taxSummary).toMatch(/calcularLineaDelCarrito\(item,\s*\[\],\s*taxIncluded\)/);
      expect(taxSummary).toMatch(/cartId:\s*cart\.id/);
      expect(taxSummary).toMatch(/linesSignature/);
      expect(taxSummary).not.toMatch(/calculateCartTaxes/);
    });

    test('CartView: ignora totales de otro carrito y retira el override con subtotal 0', () => {
      expect(cartView).toMatch(/if\s*\(\s*totals\.cartId\s*!==\s*cartId\s*\)\s*return/);
      expect(cartView).toMatch(/setTotals\s*\(\s*cartId\s*,\s*null\s*\)/);
    });
  });

  // === Caso 16: callbacks de onAuthStateChange nunca son async ===
  // auth-js 2.69 hace `await` de los callbacks de onAuthStateChange DENTRO
  // del lock global de sesión (_notifyAllSubscribers corre con lockAcquired =
  // true). Si un callback es async y hace await de algo que vuelve a pedir la
  // sesión (getSession/getUser o cualquier query REST con jwt), la promesa se
  // encadena sobre sí misma: deadlock permanente. Ninguna query de Supabase
  // volvía a salir de la pestaña y todas las páginas quedaban en skeleton
  // hasta recargar (bug de navegación client-side de sep-2026; origen:
  // usePermissionContext con `await loadContext()`).
  describe('16. Ningún callback de onAuthStateChange es async', () => {
    const allFiles = walkDir(SRC_ROOT).filter((f) => !isExcluded(f));
    const violations: string[] = [];

    beforeAll(() => {
      for (const file of allFiles) {
        const content = stripAllComments(readFile(file));
        if (/onAuthStateChange\s*\(\s*async\b/.test(content)) {
          violations.push(rel(file));
        }
      }
    });

    test('los callbacks se ejecutan fire-and-forget (sin async/await)', () => {
      expect(violations).toEqual([]);
    });
  });

  // === Caso 17 (F11 r2): la vista materializada de salud no existe para la app ===
  // Era una vista sin RLS (31 205 filas de 15 organizaciones, SELECT para anon
  // y authenticated) con un cálculo distinto al de `fn_customer_health` + config.
  // r1 le cableó «Medir ahora»; r2 borró todos los lectores. El orquestador
  // retira el GRANT a `authenticated` y la vista cuando este caso esté verde.
  describe('17. Ningún archivo de src/ nombra la vista materializada de salud', () => {
    const MV_NAME = ['mv_customer', 'health'].join('_');
    const violations: string[] = [];
    beforeAll(() => {
      // Incluye tests y fixtures: un doble que la modele vuelve a invitar a leerla.
      for (const file of walkDir(SRC_ROOT).filter((f) => !f.includes('node_modules'))) {
        if (path.resolve(file) === path.resolve(__filename)) continue;
        if (readFile(file).includes(MV_NAME)) violations.push(rel(file));
      }
    });
    test('ni código ni comentarios ni tests nombran la vista', () => {
      expect(violations).toEqual([]);
    });
  });

  // === Caso 18 (F0-JOBS r3, QA r2 N-3): un solo contrato de scheduling ===
  // `9c0288a7` bajó el drenaje de Vercel a `*/2` sin tocar la ruta, la UI ni
  // FASE-00, que siguieron prometiendo «cada minuto». Desde r3 la cadencia y
  // los kinds por schedule viven en `src/lib/jobs/schedule.ts`; este caso
  // impide que `vercel.json` y ese módulo vuelvan a divergir.
  describe('18. vercel.json coincide con src/lib/jobs/schedule.ts', () => {
    const vercel = JSON.parse(readFile(path.join(REPO_ROOT, 'vercel.json'))) as { crons?: { path: string; schedule: string }[] };
    const jobsCrons = (vercel.crons ?? []).filter((c) => c.path === JOBS_RUN_PATH).map((c) => c.schedule);

    test('el drenaje total es */DRAIN_INTERVAL_MIN y DRAIN_INTERVAL_MIN es un entero de 1 a 59', () => {
      expect(Number.isInteger(DRAIN_INTERVAL_MIN)).toBe(true);
      expect(DRAIN_INTERVAL_MIN).toBeGreaterThanOrEqual(1);
      expect(DRAIN_INTERVAL_MIN).toBeLessThan(60);
      expect(DRAIN_SCHEDULE).toBe(`*/${DRAIN_INTERVAL_MIN} * * * *`);
      expect(VERCEL_SCHEDULE_KINDS[DRAIN_SCHEDULE]).toBeUndefined();
    });

    test('cada cron de /api/crm/jobs/run en vercel.json es el drenaje total o una clave de VERCEL_SCHEDULE_KINDS', () => {
      expect(jobsCrons.length).toBeGreaterThan(0);
      const unknown = jobsCrons.filter((s) => !JOBS_RUN_SCHEDULES.includes(s));
      expect(unknown).toEqual([]);
    });

    test('todo schedule declarado en schedule.ts existe en vercel.json exactamente una vez', () => {
      for (const schedule of JOBS_RUN_SCHEDULES) {
        expect(jobsCrons.filter((s) => s === schedule)).toHaveLength(1);
      }
    });

    test('el código de JOBS (runner, ruta, UI) no cablea cron strings ni promete «cada minuto»', () => {
      const scopes = [path.join(SRC_ROOT, 'lib', 'jobs'), path.join(SRC_ROOT, 'app', 'api', 'crm', 'jobs'), path.join(SRC_ROOT, 'components', 'crm', 'config')];
      const offenders: string[] = [];
      for (const file of scopes.flatMap((d) => walkDir(d)).filter((f) => !isExcluded(f))) {
        if (rel(file) === 'lib/jobs/schedule.ts') continue;
        const content = stripAllComments(readFile(file));
        if (/(['"`])(\*\/\d+|\d+ \d+|\*) \* \* \* \*\1/.test(content) || /cada minuto|≤1 min|cada 2 minutos/.test(content)) {
          offenders.push(rel(file));
        }
      }
      expect(offenders).toEqual([]);
    });
  });

  // === Caso 19: un solo punto de cobro de créditos de IA (F0-REG r2) ===
  //
  // CLAUDE.md: el cobro de créditos de IA tiene un punto único,
  // `chargeAiCredits`/`refundAiCredits` (`withAiCharge`) en
  // `src/lib/services/crm/aiCostService.ts`: RPC atómico ANTES del proveedor,
  // reembolso si el proveedor falla, 402 tipado. `consumeAICredits`
  // (`aiCreditsService.ts`) cobra DESPUÉS y sin costo en USD: el QA de F0-REG
  // r1 (alto 6) la encontró viva en 12 llamadores V3. Se mantiene solo para
  // ellos (allow-list cerrada, uno por línea para que el diff cante). Ningún
  // archivo nuevo puede importarla: usar `withAiCharge`. Cuando un llamador
  // migre, se quita de la lista; la lista solo puede encoger.
  describe('19. Ningún archivo nuevo importa consumeAICredits (punto único de cobro)', () => {
    const LEGACY_CALLERS = new Set([
      'app/api/ai-assistant/generate-image/route.ts',
      'app/api/ai-assistant/improve-text/route.ts',
      'app/api/ai-assistant/pm-assist/route.ts',
      'app/api/ai-assistant/pm-planner/route.ts',
      'app/api/ai-assistant/seo-keywords/route.ts',
      'app/api/chat/ai/auto-response/route.ts',
      'app/api/chat/ai/classify-intent/route.ts',
      'app/api/chat/ai/generate-response/route.ts',
      'app/api/chat/ai/generate-summary/route.ts',
      // 'app/api/chat/ai/lab-test/route.ts' salió de la lista (2026-11-13): el
      // Laboratorio genera con el núcleo compartido de `ai-auto-response` y
      // cobra con `chargeAiCredits` después de recibir la respuesta.
      // 'lib/services/reportes/reportAgentService.ts' salió de la lista al
      // retirarse con `/api/ai-assistant/reportes` (Figma Reportes §22): las
      // preguntas de reportes las cobra el GO Asistente con `chargeAiCredits`.
    ]);

    test('solo los llamadores V3 de la allow-list importan consumeAICredits', () => {
      const offenders = walkDir(SRC_ROOT)
        .filter((f) => !isExcluded(f))
        .filter((f) => !rel(f).endsWith('lib/services/aiCreditsService.ts')) // define la función
        .filter((f) => /\bconsumeAICredits\b/.test(stripAllComments(readFile(f))))
        .map(rel)
        .filter((r) => !LEGACY_CALLERS.has(r));
      expect(offenders).toEqual([]);
    });

    test('withAICreditsCheck delega en withAiCharge (no cobra después del proveedor)', () => {
      const src = stripAllComments(readFile(path.join(SRC_ROOT, 'lib/services/aiCreditsService.ts')));
      const body = src.slice(src.indexOf('export async function withAICreditsCheck'));
      expect(body).toMatch(/return withAiCharge\(/);
      expect(body).not.toMatch(/consumeAICredits\(/);
    });
  });
  // === Caso 20: integration_connections nunca se filtra por 'active' ===
  //
  // Seis webhooks (mercadopago, meta ×2, paypal, payu, stripe) buscaban su
  // conexión con `.eq('status', 'active')`. Verificado por MCP el 2026-09-15:
  // el CHECK `integration_connections_status_check` admite solo
  // draft|connected|paused|error|revoked, y las conexiones reales están en
  // `connected`. Ninguna de esas rutas encontraba jamás la conexión: el
  // proveedor recibía `verified: false` y nadie se enteraba.
  //
  // El único estado utilizable vive en `INTEGRATION_CONNECTION_USABLE_STATUS`
  // (`src/lib/integrations/connectionStatus.ts`). F10 definió antes
  // `STRIPE_CONNECTION_USABLE_STATUS` en el CRM; las dos deben seguir iguales.
  //
  // OJO: `integration_credentials.status` SÍ admite 'active'
  // (active|expired|revoked|rotating). Esta guarda es solo para
  // `integration_connections`, dentro de una misma sentencia (sin `;` en medio).
  describe('20. Ningún archivo filtra integration_connections por status = active', () => {
    const pattern = /\.from\(\s*['"]integration_connections['"]\s*\)[^;]*?\.eq\(\s*['"]status['"]\s*,\s*['"]active['"]\s*\)/;

    test('ningún archivo de src/ (ni ws-server.ts) usa el estado inexistente', () => {
      const offenders = walkDir(SRC_ROOT)
        .filter((f) => !isExcluded(f))
        .filter((f) => pattern.test(stripAllComments(readFile(f))))
        .map(rel);
      const ws = path.join(REPO_ROOT, 'ws-server.ts');
      if (fs.existsSync(ws) && pattern.test(stripAllComments(readFile(ws)))) offenders.push('ws-server.ts');
      expect(offenders).toEqual([]);
    });

    test('la constante compartida es connected y coincide con la del CRM (F10)', () => {
      const shared = stripAllComments(readFile(path.join(SRC_ROOT, 'lib/integrations/connectionStatus.ts')));
      expect(shared).toMatch(/INTEGRATION_CONNECTION_USABLE_STATUS(?::\s*IntegrationConnectionStatus)?\s*=\s*'connected'/);
      const crm = stripAllComments(readFile(path.join(SRC_ROOT, 'lib/services/crm/stripePaymentLinkService.ts')));
      expect(crm).toMatch(/STRIPE_CONNECTION_USABLE_STATUS\s*=\s*'connected'/);
    });

    test('los seis handlers corregidos usan la constante compartida', () => {
      const routes = [
        'app/api/integrations/mercadopago/webhook/route.ts',
        'app/api/integrations/meta/product-sync/route.ts',
        'app/api/integrations/meta/webhook/route.ts',
        'app/api/integrations/paypal/webhook/route.ts',
        'app/api/integrations/payu/webhook/route.ts',
        'app/api/integrations/stripe/webhook/route.ts',
      ];
      for (const r of routes) {
        const src = stripAllComments(readFile(path.join(SRC_ROOT, r)));
        expect(src).toMatch(/\.from\(\s*['"]integration_connections['"]\s*\)[^;]*?\.eq\(\s*['"]status['"]\s*,\s*INTEGRATION_CONNECTION_USABLE_STATUS\s*\)/);
      }
    });
  });
});

// === Caso 21: ningún fuente .ts/.tsx bajo src/ lleva bytes de control ===
//
// F0-SEC r4 (qa r3 §6). Un test del tester r3 llevaba un NUL (0x00) literal
// dentro de una cadena en vez de `\u0000`: `file` lo reportaba como `data`,
// `grep` como «Binary file … matches» y `git diff` como «Binary files differ».
// Es la misma clase de problema que dejó `PROGRESS.md` inutilizable el
// 2026-09-10 (CLAUDE.md §Ciclo /loop: backticks dentro de una cadena entre
// comillas dobles de PowerShell se convierten en NUL, VT o BEL). Este mismo
// archivo llevaba un 0x01 en un regex del caso JOBS (donde tenía que ir `\1`),
// lo que dejaba muerta la guarda de cron strings: se corrigió en la misma ronda.
//
// Se revisa TODO `src/` (tests incluidos: el ofensor era un test) y se leen los
// bytes crudos, no el texto decodificado. Cualquier carácter que un fuente
// necesite se escribe como secuencia de escape (`\u0000`, `\x1b`), nunca en
// crudo. Sin allow-list: no hay ningún motivo legítimo para un byte de control.
describe('21. Ningún .ts/.tsx bajo src/ contiene bytes de control (< 0x20 salvo \\t, \\n, \\r)', () => {
  jest.setTimeout(60000);
  const CONTROL_BYTE = /[\x00-\x08\x0B\x0C\x0E-\x1F]/;

  test('el detector reconoce NUL, SOH, BEL, VT y ESC y tolera \\t, \\n, \\r', () => {
    for (const bad of ['\x00', '\x01', '\x07', '\x0B', '\x1B']) expect(CONTROL_BYTE.test(`a${bad}b`)).toBe(true);
    expect(CONTROL_BYTE.test('a\tb\nc\r\n')).toBe(false);
    expect(CONTROL_BYTE.test('\\u0000 como secuencia de escape')).toBe(false);
  });

  test('ningún archivo fuente (tests incluidos) lleva bytes de control en crudo', () => {
    const offenders: string[] = [];
    for (const file of walkDir(SRC_ROOT)) {
      // latin1: un byte → un carácter, sin decodificar UTF-8 (no interesa el texto, sino los bytes).
      const raw = fs.readFileSync(file).toString('latin1');
      const m = CONTROL_BYTE.exec(raw);
      if (m) {
        const line = raw.slice(0, m.index).split('\n').length;
        offenders.push(`${rel(file)}:${line} (0x${raw.charCodeAt(m.index).toString(16).padStart(2, '0')})`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

// === Caso 22: el asiento de devengo de una venta es uno solo ===
/**
 * 22. El asiento de devengo de una venta es UNO, y se ancla al hecho.
 *
 * Antes este guardarraíl vigilaba la migración F-52, que exigía tres consultas
 * de reglas filtrando por `is_credit` y la idempotencia por `(source,
 * source_id)`. Ese diseño quedó superado el 2026-09-23: la migración del bloque
 * 1 contable lo sustituye porque, tal cual, **dos organizaciones sin
 * `conditions` no generaban ningún asiento de venta POS** y la idempotencia por
 * origen no veía el duplicado —la misma venta contabilizada por `sales` y por
 * `invoice_sales`—. Se apunta al archivo nuevo y se comprueba el diseño nuevo;
 * mantenerlo sobre el archivo viejo era vigilar algo que ya no se ejecuta.
 */
describe('22. Asiento de venta: un solo hecho, clave natural y respaldo sin conditions', () => {
  const migracion = path.join(
    REPO_ROOT,
    'supabase',
    'migrations',
    '20260923040000_asiento_de_venta_unico_por_hecho.sql'
  );
  const rollback = path.join(
    REPO_ROOT,
    'supabase',
    'rollbacks',
    '20260923040000_asiento_de_venta_unico_por_hecho_rollback.sql'
  );
  let sql = '';

  beforeAll(() => {
    expect(fs.existsSync(migracion)).toBe(true);
    expect(fs.existsSync(rollback)).toBe(true);
    sql = readFile(migracion);
  });

  test('las dos funciones derivan contado/crédito del saldo real', () => {
    const derivaciones = sql.match(/v_is_credit\s*:=\s*COALESCE\(NEW\.balance,\s*0\)\s*>\s*0/g) ?? [];
    expect(derivaciones).toHaveLength(2);
    expect(sql).not.toMatch(/v_is_credit\s*:=\s*\(?NEW\.payment_method/);
    expect(sql).not.toMatch(/v_is_credit\s*:=\s*\(?NEW\.payment_status/);
  });

  test('una regla sin conditions sirve de respaldo, y la de la condición contraria nunca', () => {
    const respaldos =
      sql.match(
        /conditions->>'is_credit'\s+IS\s+NULL\s+OR\s+\(conditions->>'is_credit'\)::boolean\s*=\s*v_is_credit/g
      ) ?? [];
    expect(respaldos).toHaveLength(2);
  });

  test('las dos vías emiten la misma clave del hecho para la misma venta', () => {
    expect(sql).toMatch(/'accrual:sale:'\s*\|\|\s*NEW\.sale_id::text/);
    expect(sql).toMatch(/'accrual:sale:'\s*\|\|\s*NEW\.id::text/);
    const claves = sql.match(/p_fact_key\s*:=\s*v_fact_key/g) ?? [];
    expect(claves).toHaveLength(2);
  });

  test('el disparador del POS es diferido, para que la factura mande cuando exista', () => {
    expect(sql).toMatch(
      /create\s+constraint\s+trigger\s+trg_auto_journal_sale_pos[\s\S]*?deferrable\s+initially\s+deferred/i
    );
  });

  test('las dos funciones SECURITY DEFINER fijan search_path', () => {
    const definidas =
      sql.match(/security\s+definer\s+set\s+search_path\s+to\s+'public',\s*'pg_temp'/gi) ?? [];
    expect(definidas).toHaveLength(2);
  });
});

/**
 * 23. El kardex admite exactamente los orígenes que el código escribe.
 *
 * Durante catorce meses `stock_movements_source_check` rechazó ocho valores que
 * el código escribía. Seis fallaban en silencio —el error moría en un
 * `console.warn` y las existencias quedaban modificadas sin movimiento— y dos
 * reventaban el traslado. Ninguna recepción de orden de compra ni ningún
 * traslado llegó al kardex en ese tiempo.
 *
 * Este guardarraíl exige que las tres cosas digan lo mismo: la migración del
 * CHECK, la lista de TypeScript y lo que el código escribe de verdad.
 */
describe('23. stock_movements.source: CHECK, lista de TS y código coinciden', () => {
  // La ÚLTIMA migración que redefine el CHECK manda. Antes se leía siempre
  // 20260923100000; compras F1 (20260926130000) lo amplió con `purchase_void`,
  // que `fn_void_purchase_invoice` escribía y el CHECK rechazaba (anular una
  // compra recibida fallaba siempre). Una ampliación futura se hace igual: la
  // migración nueva + `origenesMovimientoStock.ts`, en el mismo commit.
  const DIR_MIGRACIONES = path.join(REPO_ROOT, 'supabase', 'migrations');
  const migracion = path.join(
    DIR_MIGRACIONES,
    fs
      .readdirSync(DIR_MIGRACIONES)
      .filter((f) => f.endsWith('.sql'))
      .sort()
      .filter((f) => /add\s+constraint\s+stock_movements_source_check/i.test(readFile(path.join(DIR_MIGRACIONES, f))))
      .pop() ?? '20260923100000_stock_movements_admite_los_origenes_que_el_codigo_escribe.sql'
  );

  /** Valores del `check (source = any (array[...]))` de la migración. */
  function origenesDeLaMigracion(): string[] {
    const sql = readFile(migracion);
    const bloque = sql.match(/add\s+constraint\s+stock_movements_source_check[\s\S]*?\]\)\)/i)?.[0];
    expect(bloque).toBeDefined();
    return Array.from(bloque!.matchAll(/'([a-z_]+)'/g)).map((m) => m[1]);
  }

  /**
   * Orígenes que el código escribe: los literales de `source:` en un INSERT a
   * `stock_movements`, y los que se pasan a `stockMovementService`, que los
   * formatea siempre como un argumento en su propia línea.
   */
  function origenesDelCodigo(): Map<string, string[]> {
    const encontrados = new Map<string, string[]>();
    const anota = (valor: string, archivo: string) => {
      const donde = encontrados.get(valor) ?? [];
      donde.push(path.relative(REPO_ROOT, archivo));
      encontrados.set(valor, donde);
    };

    for (const archivo of walkDir(SRC_ROOT).filter((f) => !f.includes('__tests__'))) {
      const lineas = readFile(archivo).split('\n');

      for (let i = 0; i < lineas.length; i += 1) {
        const abreInsert = lineas[i].includes("from('stock_movements')");
        const abreServicio = /stockMovementService\.\w+\(/.test(lineas[i]);
        if (!abreInsert && !abreServicio) continue;

        for (let j = i; j < Math.min(i + 20, lineas.length); j += 1) {
          if (abreInsert) {
            const m = lineas[j].match(/\bsource:\s*'([a-z_]+)'/);
            if (m) anota(m[1], archivo);
          }
          if (abreServicio) {
            // El origen viaja como último argumento, solo en su línea.
            const m = lineas[j].match(/^\s*'([a-z_]+)',?\s*$/);
            if (m) anota(m[1], archivo);
          }
        }
      }
    }

    return encontrados;
  }

  test('la lista de TypeScript es exactamente la de la migración', () => {
    expect([...ORIGENES_MOVIMIENTO_STOCK].sort()).toEqual(origenesDeLaMigracion().sort());
  });

  test('todo origen que el código escribe está admitido por el CHECK', () => {
    const admitidos = new Set(origenesDeLaMigracion());
    const escritos = origenesDelCodigo();

    // Que el rastreo siga encontrando algo: si un cambio de formato lo deja a
    // cero, este guardarraíl pasaría sin comprobar nada. El piso baja a medida
    // que los escritores TS pasan a RPC (§3.2): B3 (2026-09-29) retiró
    // TransferenciasService, el último que escribía transfer_out/transfer_in
    // desde TS (ahora fn_traslado_* por fn_inv_int_mover), así que transfer_in
    // ya no se exige aquí. B8 (2026-09-29) retiró la recepción de OC del
    // navegador (purchase_order ahora solo lo escribe fn_oc_recepcionar por
    // fn_kardex_entrada_compra_int): se exige purchase_invoice, que sigue en TS.
    // B9 (2026-09-29) retiró el reembolso web (web_refund ahora por
    // fn_stock_entrada_al_costo) y la confirmación web por servidor
    // (fn_pedido_web_confirmar_stock): el piso baja de 5 a 4.
    expect(escritos.size).toBeGreaterThanOrEqual(4);
    expect([...escritos.keys()]).toEqual(expect.arrayContaining(['purchase_invoice']));

    const rechazados = [...escritos.entries()]
      .filter(([valor]) => !admitidos.has(valor))
      .map(([valor, archivos]) => `${valor} (${archivos.join(', ')})`);

    // Si esto falla: añade el valor a origenesMovimientoStock.ts Y a una
    // migración que amplíe el CHECK, en el mismo commit. Quitarlo de aquí deja
    // el movimiento sin escribir y el kardex incompleto, sin ningún error
    // visible.
    expect(rechazados).toEqual([]);
  });

  test('esOrigenMovimientoValido reconoce los que antes se rechazaban', () => {
    for (const valor of ['purchase_order', 'transfer_out', 'transfer_in', 'invoice_void']) {
      expect(esOrigenMovimientoValido(valor)).toBe(true);
    }
    expect(esOrigenMovimientoValido('no_existe')).toBe(false);
  });
});

/**
 * 24. Los colores salen de Figma, y solo de Figma.
 *
 * `src/styles/figma-tokens.json` es la instantánea de las variables de Figma y
 * `src/styles/tokens.css` se genera de ella con `scripts/generar-tokens-css.mjs`.
 * Este guardarraíl falla si el CSS se edita a mano, si el JSON cambia sin
 * regenerar, si el tema de Tailwind apunta a una variable que no existe, o si la
 * escala azul de Tailwind deja de coincidir con la de Figma (que es la que da el
 * azul de marca a las ~12.000 clases `*-blue-*` ya existentes).
 */
describe('24. Tokens de diseño: Figma → tokens.css → Tailwind', () => {
  const figma = JSON.parse(readFile(path.join(SRC_ROOT, 'styles', 'figma-tokens.json')));
  const css = readFile(path.join(SRC_ROOT, 'styles', 'tokens.css'));
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const tema = require(path.join(SRC_ROOT, 'styles', 'tailwind-theme.js'));

  test('tokens.css es exactamente lo que genera el script (no se edita a mano)', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { execFileSync } = require('child_process');
    const generado = execFileSync(
      process.execPath,
      [path.join(REPO_ROOT, 'scripts', 'generar-tokens-css.mjs'), '--stdout'],
      { encoding: 'utf8' }
    );
    expect(css.replace(/\r\n/g, '\n')).toBe(generado);
  });

  test('cada token semántico de Figma existe en modo claro y oscuro', () => {
    const [claro, oscuro] = css.split('.dark {');
    for (const token of Object.keys(figma.semanticos)) {
      const variable = `--${token.replace(/\//g, '-')}:`;
      expect(claro).toContain(variable);
      expect(oscuro).toContain(variable);
    }
  });

  test('el tema de Tailwind solo referencia variables que tokens.css define', () => {
    const definidas = new Set(Array.from(css.matchAll(/(--[a-z0-9-]+):/g)).map((m) => m[1]));
    const usadas = new Set<string>();
    const recorrer = (valor: unknown) => {
      if (typeof valor === 'string') {
        for (const m of valor.matchAll(/var\((--[a-z0-9-]+)\)/g)) usadas.add(m[1]);
      } else if (valor && typeof valor === 'object') {
        Object.values(valor as Record<string, unknown>).forEach(recorrer);
      }
    };
    recorrer(tema);
    const huerfanas = [...usadas].filter((v) => !definidas.has(v));
    expect(usadas.size).toBeGreaterThan(40);
    expect(huerfanas).toEqual([]);
  });

  test('la escala azul de Tailwind es la de Figma, tono por tono', () => {
    for (const [token, hex] of Object.entries(figma.primitivos as Record<string, string>)) {
      const m = token.match(/^blue\/(\d+)$/);
      if (m) expect(tema.colors.blue[m[1]].toLowerCase()).toBe(hex.toLowerCase());
    }
    // La marca y la acción, explícitas: son las que más se ven.
    expect(tema.colors.blue[500]).toBe('#4361ee');
    expect(tema.colors.blue[600]).toBe('#3651d4');
  });

  test('los grises de Tailwind son los slate de Figma', () => {
    for (const [token, hex] of Object.entries(figma.primitivos as Record<string, string>)) {
      const m = token.match(/^slate\/(\d+)$/);
      if (m) expect(tema.colors.gray[m[1]].toLowerCase()).toBe(hex.toLowerCase());
    }
  });

  test('tailwind.config.js ya no declara colores sueltos: todo sale del tema', () => {
    const config = readFile(path.join(REPO_ROOT, 'tailwind.config.js'));
    expect(config).toContain("require('./src/styles/tailwind-theme')");
    expect(config).not.toMatch(/#0070f3/i);
  });
});

describe('25. Shell: un solo catálogo de navegación y nada decidido por el nombre del rol', () => {
  // El menú tuvo cuatro copias (sidebar, DynamicSidebar, AppLayout y
  // modulePages) que ya no coincidían entre sí. Desde el rediseño del shell la
  // única fuente es `src/lib/navigation/catalog.ts`; lo demás se deriva.
  const shellDirs = ['components/shell', 'components/app-layout'].map((d) => path.join(SRC_ROOT, d));
  const archivosShell = shellDirs.flatMap((d) => walkDir(d)).filter((f) => !/__tests__/.test(f));

  test('los componentes del shell viejo no vuelven', () => {
    const retirados = [
      'components/app-layout/Sidebar',
      'components/layout/DynamicSidebar.tsx',
      'components/layout/sidebar',
      'components/common/BranchSelector.tsx',
      'components/common/OrganizationSelector.tsx',
      'components/app-layout/Header/AppHeader.tsx',
      'components/app-layout/Header/NotificationsMenu.tsx',
      'components/app-layout/ProfileDropdownMenu.tsx',
    ];
    const presentes = retirados.filter((r) => fs.existsSync(path.join(SRC_ROOT, r)));
    expect(presentes).toEqual([]);
  });

  test('ningún archivo del shell declara su propia lista de módulos o rutas', () => {
    const conLista = archivosShell
      .filter((f) => {
        const src = readFile(f);
        const rutas = src.match(/href:\s*['"`]\/app\//g) ?? [];
        return /(const|let|var)\s+MODULES_WITH_SUBMENU/.test(src) || rutas.length > 3;
      })
      .map(rel);
    expect(conLista).toEqual([]);
  });

  test('modulePages.ts se deriva del catálogo', () => {
    const src = readFile(path.join(SRC_ROOT, 'lib/config/modulePages.ts'));
    expect(src).toMatch(/from '@\/lib\/navigation\/catalog'/);
    expect(src.match(/href:\s*['"`]\/app\//g) ?? []).toEqual([]);
  });

  test('el shell y branchService no deciden permisos comparando el nombre del rol', () => {
    const archivos = [...archivosShell, path.join(SRC_ROOT, 'lib/services/branchService.ts')];
    // Solo comparaciones con nombres de rol de administración: `message.role ===
    // 'user'` (rol de un mensaje del chat) no es un permiso.
    const patron =
      /(role_?name|\.role|rolename)\s*===?\s*['"`](super admin|admin de organización|administrador|admin|owner|propietario)['"`]|['"`](super admin|admin de organización|administrador|admin|owner|propietario)['"`]\s*===?/i;
    // El patrón tiene que atrapar lo que se retiró de branchService.
    expect(patron.test("isAdmin = roleName === 'Super Admin' || roleName === 'Admin de organización';")).toBe(true);
    expect(patron.test("message.role === 'user'")).toBe(false);
    const infractores = archivos.filter((f) => patron.test(readFile(f))).map(rel);
    expect(infractores).toEqual([]);
  });
});

describe('26. Compras: un solo asiento por hecho, con la factura (ADR-CC-009)', () => {
  // La compra se contabiliza solo con la factura del proveedor
  // (fn_auto_journal_purchase). La cuenta por pagar y la recepción de la orden
  // generaban asientos del mismo hecho (F-59), y el disparador de ajustes de
  // inventario trataba las entradas por compra como ajuste.
  const dirMigraciones = path.join(REPO_ROOT, 'supabase', 'migrations');
  const migraciones = fs
    .readdirSync(dirMigraciones)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((f) => ({ nombre: f, sql: readFile(path.join(dirMigraciones, f)) }));

  const ultimaQueMenciona = (patron: RegExp) => [...migraciones].reverse().find((m) => patron.test(m.sql));

  test.each(['trg_auto_journal_ap', 'trg_auto_journal_purchase_order'])(
    '%s queda deshabilitado y ninguna migración posterior lo reactiva',
    (disparador) => {
      const patron = String.raw`(enable|disable)\s+trigger\s+` + disparador + String.raw`\b`;
      const ultima = ultimaQueMenciona(new RegExp(patron, 'i'));
      expect(ultima?.nombre).toBeDefined();
      const ordenes = [...ultima!.sql.matchAll(new RegExp(patron, 'gi'))];
      expect(ordenes[ordenes.length - 1][1].toLowerCase()).toBe('disable');
    }
  );

  test('el disparador de ajustes de inventario no contabiliza compras ni traslados', () => {
    // La última que la DEFINE (`create or replace`). Inventario B0 (P4,
    // 20260929020600_inv_b0_7_asiento_unico_ajuste) la parchea sobre la
    // definición viva con md5 comprobado y un solo marcador, sin tocar esta
    // exclusión: esa migración solo la nombra y no cuenta como definición.
    const ultima = ultimaQueMenciona(/create\s+or\s+replace\s+function\s+public\.fn_auto_journal_stock_movement\s*\(/i);
    expect(ultima).toBeDefined();
    const cuerpo = ultima!.sql.slice(ultima!.sql.search(/function\s+public\.fn_auto_journal_stock_movement\s*\(/i));
    const exclusion = cuerpo.match(/IF\s+NEW\.source\s+IN\s*\(([^)]*)\)\s*THEN\s*RETURN\s+NEW/i);
    expect(exclusion).not.toBeNull();
    // `purchase_void`: la anulación de una compra ya revierte el devengo con el
    // contra-asiento espejo; un asiento de ajuste lo duplicaba. La apertura
    // (`initial`) sí se contabiliza: inventario contra patrimonio (3105), no
    // contra la clase 6. Por eso no entra en esta lista. Compras y traslados
    // siguen fuera: los contabiliza su propio documento.
    for (const origen of ['purchase_order', 'purchase_invoice', 'purchase_void', 'transfer_out', 'transfer_in', 'purchase', 'transfer']) {
      expect(exclusion![1]).toContain(`'${origen}'`);
    }
    expect(exclusion![1]).not.toContain(`'initial'`);
    expect(cuerpo.toLowerCase()).toContain('entrada_clase_6');
  });

  test('ningún servicio de compras escribe asientos por su cuenta', () => {
    // L7 del plan de compras: también los servicios y rutas nuevos de compras y CxP.
    const nuevos = [
      ...fs.readdirSync(path.join(SRC_ROOT, 'lib/services/compras')).filter((f) => f.endsWith('.ts')).map((f) => `lib/services/compras/${f}`),
    ];
    for (const archivo of ['lib/services/purchaseOrderService.ts', 'components/finanzas/facturas-compra/FacturasCompraService.ts', ...nuevos]) {
      const src = readFile(path.join(SRC_ROOT, archivo));
      expect(src).not.toMatch(/from\(\s*['"`]journal_(entries|lines)['"`]\s*\)\s*\.\s*(insert|upsert)/);
    }
  });
});

describe('26b. Compras y CxP: una sola RPC para registrar la compra y nada escrito a mano', () => {
  // Plan docs/implementacion/FACTURAS-COMPRA-CXP-PLAN.md (F1–F13). Registrar una
  // compra estaba implementado tres veces (formulario, GO Assistant y generador
  // desde OC) y cada una escribía la factura, la CxP y el costo a su manera. Hoy
  // es fn_factura_compra_guardar/confirmar/desde_oc; la CxP nace y se recalcula
  // por disparador (D2/D4), el costo va por fn_kardex_entrada_compra con vigencia
  // y el estado de la factura solo lo cambian las RPC.
  const escritura = (tabla: string) =>
    new RegExp(String.raw`from\(\s*['"\`]` + tabla + String.raw`['"\`]\s*\)[\s\S]{0,200}?\.(insert|update|upsert|delete)\(`);

  /** Superficie NUEVA de compras y CxP: nada de escrituras directas. */
  const nuevos = () =>
    [
      'lib/services/compras',
      'components/finanzas/facturas-compra/listado',
      'components/finanzas/facturas-compra/detalle',
      'components/finanzas/facturas-compra/formulario',
      'components/finanzas/cuentas-por-pagar/listado',
      'components/finanzas/cuentas-por-pagar/detalle',
    ]
      .flatMap((d) => walkDir(path.join(SRC_ROOT, d)))
      .concat(
        [
          'RegistrarPagoProveedor.tsx',
          'ProgramarPagoDialog.tsx',
          'AprobacionesPanel.tsx',
          'EstadoCuentaProveedorDialog.tsx',
          'CertificadoRetencionesDialog.tsx',
          'PlanCuotasDialog.tsx',
          // BandaAntiguedad.tsx subió al kit (kit/documento/BandaAntiguedad, compartida
          // con CxC; solo pinta lo que recibe). Los dos diálogos de arriba son ahora
          // adaptadores de kit/documento/PlanCuotasDialog y EstadoCuentaDialog.
        ].map((f) => path.join(SRC_ROOT, 'components/finanzas/cuentas-por-pagar', f)),
      )
      .filter((f) => !isExcluded(f));

  test('la superficie nueva no escribe tablas: solo llama a las rutas del servidor', () => {
    const archivos = nuevos();
    expect(archivos.length).toBeGreaterThan(10);
    const infractores = archivos.filter((f) => /\.(insert|update|upsert|delete)\(/.test(readFile(f))).map(rel);
    expect(infractores).toEqual([]);
  });

  test('nadie fuera de las migraciones escribe accounts_payable, invoice_purchase ni ap_payment_schedules (salvo el servicio viejo)', () => {
    // FacturasCompraService.ts: servicio anterior al plan, ya sin pantallas que lo
    // monten (las páginas usan listado/detalle/formulario). Lo fijan las pruebas de
    // caracterización de src/__tests__/finanzas/compras y lo importan todavía los
    // modales viejos de CxP; se borra en cuanto esas pruebas apunten a las RPC.
    // Igual CuentasPorPagarService.ts e id/service.ts (cuotas a mano en
    // ap_installments): el listado y el detalle viejos de CxP ya no se montan
    // (plan de cuotas por fn_cxp_crear_plan_cuotas), pero los fijan
    // antiguedadCxp/planCuotas y la exportación a banca, que otro frente edita.
    const PERMITIDOS = new Set([
      'components/finanzas/facturas-compra/FacturasCompraService.ts',
      'components/finanzas/cuentas-por-pagar/CuentasPorPagarService.ts',
      'components/finanzas/cuentas-por-pagar/id/service.ts',
    ]);
    const infractores = walkDir(SRC_ROOT)
      .filter((f) => !isExcluded(f) && !PERMITIDOS.has(rel(f)))
      .filter((f) => {
        const src = readFile(f);
        return ['accounts_payable', 'invoice_purchase', 'ap_payment_schedules', 'ap_installments'].some((t) => escritura(t).test(src));
      })
      .map(rel);
    expect(infractores).toEqual([]);
  });

  test('compras no escribe product_costs: el costo lo pone la base con vigencia', () => {
    const archivos = [
      ...nuevos(),
      path.join(SRC_ROOT, 'lib/services/purchaseOrderService.ts'),
      path.join(SRC_ROOT, 'components/finanzas/facturas-compra/FacturasCompraService.ts'),
    ];
    expect(archivos.filter((f) => escritura('product_costs').test(readFile(f))).map(rel)).toEqual([]);
  });

  test('el generador desde OC llama a la RPC única y no arma la factura a mano', () => {
    // Inventario B8 (2026-09-29): la factura de una OC recibida ya no la pide el
    // navegador después de recibir (clienteCompras.desdeOrden, que podía fallar
    // en silencio con la OC ya «recibida»). La genera fn_oc_recepcionar al
    // completar la orden, en la misma transacción, con fn_fc_int_desde_oc: el
    // mismo cuerpo que fn_factura_compra_desde_oc (que ahora solo exige permiso y
    // la llama). purchaseOrderService solo recibe por esa RPC.
    const src = readFile(path.join(SRC_ROOT, 'lib/services/purchaseOrderService.ts'));
    expect(src).toMatch(/recepcionarOrdenCompra\(/);
    expect(src).not.toMatch(escritura('invoice_items'));
    const migracion = readFile(path.join(SRC_ROOT, '..', 'supabase', 'migrations', '20260929170100_inv_b8_2_recepcionar.sql'));
    expect(migracion).toMatch(/v_factura\s*:=\s*public\.fn_fc_int_desde_oc\(/);
    expect(migracion).toMatch(/function public\.fn_factura_compra_desde_oc[\s\S]*?return public\.fn_fc_int_desde_oc\(p_po_uuid\)/);
  });

  test('las páginas de compras y CxP montan las pantallas nuevas (las URL no cambian)', () => {
    const paginas: Record<string, RegExp> = {
      'app/app/finanzas/facturas-compra/page.tsx': /facturas-compra\/listado\/FacturasCompraListado/,
      'app/app/inventario/facturas-compra/page.tsx': /facturas-compra\/listado\/FacturasCompraListado/,
      'app/app/finanzas/facturas-compra/nuevo/page.tsx': /facturas-compra\/formulario\/FormularioFacturaCompra/,
      'app/app/inventario/facturas-compra/nuevo/page.tsx': /facturas-compra\/formulario\/FormularioFacturaCompra/,
      'app/app/finanzas/facturas-compra/[id]/page.tsx': /facturas-compra\/detalle\/DetalleFacturaCompraV2/,
      'app/app/inventario/facturas-compra/[id]/page.tsx': /facturas-compra\/detalle\/DetalleFacturaCompraV2/,
      'app/app/finanzas/facturas-compra/[id]/editar/page.tsx': /facturas-compra\/formulario\/FormularioFacturaCompra/,
      'app/app/inventario/facturas-compra/[id]/editar/page.tsx': /facturas-compra\/formulario\/FormularioFacturaCompra/,
      'app/app/finanzas/cuentas-por-pagar/page.tsx': /cuentas-por-pagar\/listado\/CuentasPorPagarListado/,
      'app/app/finanzas/cuentas-por-pagar/[id]/page.tsx': /cuentas-por-pagar\/detalle\/CuentaPorPagarDetalle/,
      'app/app/finanzas/cuentas-por-pagar/[id]/cuotas/page.tsx': /redirect\(/,
    };
    for (const [pagina, patron] of Object.entries(paginas)) {
      expect({ pagina, ok: patron.test(readFile(path.join(SRC_ROOT, pagina))) }).toEqual({ pagina, ok: true });
    }
  });
});

describe('27. RLS del catálogo: filas globales de solo lectura y nada abierto a anon', () => {
  // Auditoría del catálogo (docs/design/AUDITORIA-CATALOGO-PRODUCCION.md):
  // un administrador de cualquier organización editaba `units` para todas, un
  // miembro cualquiera borraba las `unit_conversions` globales, `shared_images`
  // era legible e insertable entre organizaciones, y `categories` y
  // `product_tags` las leía anon (y cualquier usuario de otra organización).
  // Se cerró el 2026-09-23 con cuatro migraciones; esto impide reabrirlo.
  const MIGRACIONES = path.join(REPO_ROOT, 'supabase', 'migrations');
  const CIERRE = [
    '20260923133330_unidades_globales_solo_lectura.sql',
    '20260923133342_shared_images_por_pertenencia.sql',
    '20260923133353_categories_por_pertenencia.sql',
    '20260923133403_product_tags_por_pertenencia.sql',
  ];
  const TABLAS = ['units', 'unit_conversions', 'shared_images', 'categories', 'product_tags'];
  const sinComentariosSql = (sql: string) => sql.replace(/--.*$/gm, '');

  /** Sentencias `create policy ... on public.<tabla> ...;` de un .sql. */
  function politicas(sql: string): { tabla: string; texto: string }[] {
    const out: { tabla: string; texto: string }[] = [];
    const re = /create\s+policy\s+("[^"]+"|\w+)\s+on\s+(?:public\.)?(\w+)([\s\S]*?);/gi;
    for (const m of sinComentariosSql(sql).matchAll(re)) {
      out.push({ tabla: m[2].toLowerCase(), texto: m[0].replace(/\s+/g, ' ').toLowerCase() });
    }
    return out;
  }

  test('las cuatro migraciones del cierre existen, con su rollback', () => {
    const faltan = CIERRE.filter(
      (f) =>
        !fs.existsSync(path.join(MIGRACIONES, f)) ||
        !fs.existsSync(path.join(REPO_ROOT, 'supabase', 'rollbacks', f.replace(/\.sql$/, '_rollback.sql'))),
    );
    expect(faltan).toEqual([]);
  });

  test('en el cierre, toda política es para authenticated y va por membresía activa con (select auth.uid())', () => {
    const malas: string[] = [];
    for (const f of CIERRE) {
      for (const p of politicas(readFile(path.join(MIGRACIONES, f)))) {
        if (!/ to authenticated /.test(p.texto)) malas.push(`${f}: no es "to authenticated": ${p.texto.slice(0, 80)}`);
        if (/\bexists\s*\(/.test(p.texto)) malas.push(`${f}: EXISTS correlacionado (usar IN): ${p.texto.slice(0, 80)}`);
        if (/auth\.uid\(\)/.test(p.texto) && !/\(select auth\.uid\(\)\)/.test(p.texto)) {
          malas.push(`${f}: auth.uid() sin (select ...): ${p.texto.slice(0, 80)}`);
        }
        if (/organization_members/.test(p.texto) && !/om\.is_active = true/.test(p.texto)) {
          malas.push(`${f}: membresía sin is_active: ${p.texto.slice(0, 80)}`);
        }
      }
    }
    expect(malas).toEqual([]);
  });

  test('ninguna política de escritura de unit_conversions admite organization_id IS NULL', () => {
    const sql = readFile(path.join(MIGRACIONES, CIERRE[0]));
    const escritura = politicas(sql).filter(
      (p) => p.tabla === 'unit_conversions' && / for (insert|update|delete|all) /.test(p.texto),
    );
    expect(escritura.length).toBe(3);
    for (const p of escritura) expect(p.texto).not.toMatch(/is null/);
  });

  test('units solo tiene lectura para usuarios: ni política de escritura ni GRANT de escritura', () => {
    const sql = sinComentariosSql(readFile(path.join(MIGRACIONES, CIERRE[0]))).toLowerCase();
    const deUnits = politicas(sql).filter((p) => p.tabla === 'units');
    expect(deUnits.map((p) => / for select /.test(p.texto))).toEqual([true]);
    expect(sql).toMatch(/revoke insert, update, delete, truncate on public\.units from authenticated/);
  });

  test('ninguna migración posterior reabre estas tablas (USING/WITH CHECK true fuera de units, rol public o anon, GRANT a anon)', () => {
    const primera = CIERRE[0].slice(0, 14);
    const posteriores = fs
      .readdirSync(MIGRACIONES)
      .filter((f) => f.endsWith('.sql') && f.slice(0, 14) >= primera);
    const infracciones: string[] = [];
    for (const f of posteriores) {
      const sql = readFile(path.join(MIGRACIONES, f));
      for (const p of politicas(sql).filter((x) => TABLAS.includes(x.tabla))) {
        const abierta = /(using|with check)\s*\(\s*true\s*\)/.test(p.texto);
        if (abierta && !(p.tabla === 'units' && / for select /.test(p.texto))) {
          infracciones.push(`${f}: ${p.texto.slice(0, 90)}`);
        }
        if (/ to (public|anon)\b/.test(p.texto) || !/ to /.test(p.texto)) {
          infracciones.push(`${f}: política sin "to authenticated": ${p.texto.slice(0, 90)}`);
        }
      }
      const grants = sinComentariosSql(sql).match(/grant\s+[^;]+?\s+on\s+(?:table\s+)?(?:public\.)?(\w+)\s+to\s+[^;]*\banon\b[^;]*;/gi) ?? [];
      for (const g of grants) {
        const tabla = /on\s+(?:table\s+)?(?:public\.)?(\w+)/i.exec(g)![1].toLowerCase();
        if (TABLAS.includes(tabla)) infracciones.push(`${f}: ${g.replace(/\s+/g, ' ')}`);
      }
    }
    expect(infracciones).toEqual([]);
  });

  test('el código no escribe units desde el cliente', () => {
    const escrituras = walkDir(SRC_ROOT)
      // Filtro propio y no el helper de exclusión: testerR4 (caso 21) prohíbe
      // que ese helper aparezca en cualquier punto después del caso 21.
      .filter((f) => !/__tests__|\.test\.|\.spec\./.test(f.replace(/\\/g, '/')))
      .filter((f) => /\.from\(\s*['"`]units['"`]\s*\)\s*\.(insert|update|upsert|delete)\(/.test(stripAllComments(readFile(f))))
      .map(rel);
    expect(escrituras).toEqual([]);
  });
});

/**
 * 27b. Integraciones con credenciales de la PLATAFORMA (Open Finance, PayFac,
 * Factus): cada handler exportado se autentica solo (GO-sec, 2026-09-23;
 * docs/design/AUDITORIA-INTEGRACIONES-OPENFINANCE-PAYFAC-FACTUS.md).
 *
 * La auditoría encontró `GET`/`DELETE /api/factus/support-document?ref=` sin
 * NINGUNA autenticación en un archivo cuyo `POST` sí la tenía, `POST
 * open-finance/transfer` con la llave de la plataforma para cualquier sesión, y
 * 27 rutas de Open Finance con la organización de la query y service role. El
 * guardarraíl 5 solo mira escrituras que leen la organización del BODY; este
 * mira TODOS los métodos de estos tres árboles:
 *   - cada handler exportado (o el helper local que invoca) llama a una de las
 *     puertas del servidor: `withOrg`/`getServerOrgContext` (sesión +
 *     organización), `withPlatformAdmin`/`requirePlatformAdmin`/
 *     `resolverAlcancePayfac` (plataforma verificada con `fn_is_platform_admin`),
 *     `withCron`/`verifyCronSecret` (Bearer CRON_SECRET) o una verificación de
 *     firma fail-closed (`verificarTokenWebhookPrometeo`, `safeEqual` del HMAC);
 *   - nadie usa `createRouteHandlerClient` ni `auth.getSession()` (lee la
 *     cookie sin validar el JWT) ni resuelve la organización por «la membresía
 *     más reciente».
 * `/api/factus/**` está fuera del middleware: sin esto, un handler nuevo sin
 * guarda queda abierto a internet con la cuenta de la plataforma.
 *
 * Ampliado el 2026-09-24 (GO-sec, auditoría del POS) a los cobros QR del POS y
 * del folio: `redeban`, `breb`, `bancolombia` (incluye `wompi/create-qr`),
 * `bold` y `qr`. Ahí las rutas usaban `auth.getSession()`, la organización del
 * body y el `connectionId` del body para leer credenciales con service role.
 * Puertas adicionales de esos árboles: la firma de los webhooks
 * (`verifyWebhookSignature`, `verifyJwtNotification`) y un handler SIN
 * parámetros que responde 401 (webhook de Redeban cerrado hasta implementar
 * su firma: no puede leer la petición). Además, las rutas de cobro resuelven
 * la conexión en el servidor (`prepararCobroQr`) y nadie la toma del body.
 *
 * Ampliado otra vez el 2026-09-24 (GO-sec) a TODO `src/app/api/integrations/**`.
 * Quedaban ~40 handlers con `auth.getSession()` o sin guarda (MercadoPago,
 * PayU, PayPal, Stripe, Wompi, SendGrid, Meta, TikTok, Google Ads,
 * TripAdvisor, webhook-health, credential-rotation, OAuth de WhatsApp) que
 * tomaban el `connection_id` o la organización del body/query. Puertas
 * adicionales, todas fail-closed:
 *   - firmas de webhook de proveedor: `verifyWebhook` (HMAC de MercadoPago),
 *     `verifyWebhookEvent` (`constructEvent` de Stripe),
 *     `verificarChecksumWompi`, `verifyTwilioWebhook`, `verifyMetaSignature`,
 *     `conexionQueFirmaBold` (2026-11-19: la conexión de Bold sale de la llave
 *     secreta que valida `x-bold-signature`; sin firma válida, 401);
 *   - `verificarSuscripcionWebhook`: el GET de suscripción (token de entorno,
 *     403 sin él) de Meta, WhatsApp Cloud y TikTok;
 *   - `acceptMarketingOAuthState`: callbacks OAuth con `state` firmado
 *     (`src/lib/security/oauthState.ts`);
 *   - `requireOwnedChannel`: `whatsapp/qr/_shared.ts` (sesión +
 *     `getServerOrgContext` + canal de la organización).
 * `SIN_PUERTA_PERMITIDA` es la allow-list documentada para un handler que de
 * verdad no la necesite; hoy está vacía.
 */
describe('27b. Integraciones y Factus: todo handler pasa por una puerta del servidor', () => {
  const INTEGRACIONES = path.join(SRC_ROOT, 'app', 'api', 'integrations');
  const OPEN_FINANCE = path.join(INTEGRACIONES, 'open-finance');
  const RAICES = [INTEGRACIONES, path.join(SRC_ROOT, 'app', 'api', 'factus')];
  // `verificarWebhookLogistica` (avisos de transportadoras, Effi y Dropi, GO-1 Fase 1): resuelve la
  // conexión por la URL y rechaza (501) mientras el adaptador no verifique la firma del proveedor.
  const PUERTA_RE = /\b(withOrg|getServerOrgContext|getServerOrgContextFor|withPlatformAdmin|requirePlatformAdmin|resolverAlcancePayfac|withCron|verifyCronSecret|verificarTokenWebhookPrometeo|safeEqual|verifyWebhookSignature|verifyJwtNotification|verifyWebhook|verifyWebhookEvent|verificarChecksumWompi|verifyTwilioWebhook|verifyMetaSignature|verificarSuscripcionWebhook|acceptMarketingOAuthState|requireOwnedChannel|verificarWebhookLogistica|conexionQueFirmaBold)\s*\(/;
  /** `ruta MÉTODO` → motivo. Solo para lo que de verdad no aplique; vacía. */
  const SIN_PUERTA_PERMITIDA = new Map<string, string>([]);
  /** `export async function POST() { … 401 … }`: sin parámetros no lee nada de la petición. */
  const CERRADO_SIN_ENTRADA_RE = /^export\s+(?:async\s+)?function\s+(?:GET|POST|PUT|PATCH|DELETE)\s*\(\s*\)[\s\S]*status:\s*401\b/;
  const HANDLER_RE = /^export\s+(?:const|async\s+function|function)\s+(GET|POST|PUT|PATCH|DELETE)\b/;
  const TOP_RE = /^(export\s|async function |function |const |let )/;

  function rutas(): string[] {
    return RAICES.flatMap((r) => (fs.existsSync(r) ? walkDir(r) : [])).filter((f) => /route\.ts$/.test(f));
  }

  /** Bloques de nivel superior: `{ nombre, texto }` (handlers y helpers locales). */
  function bloques(content: string): Array<{ nombre: string; metodo: string | null; texto: string }> {
    const lineas = content.split(/\r?\n/);
    const inicios: number[] = [];
    lineas.forEach((l, i) => {
      if (TOP_RE.test(l)) inicios.push(i);
    });
    return inicios.map((ini, k) => {
      const fin = k + 1 < inicios.length ? inicios[k + 1] : lineas.length;
      const cabeza = lineas[ini];
      const metodo = HANDLER_RE.exec(cabeza)?.[1] ?? null;
      const nombre = /(?:function|const|let)\s+(\w+)/.exec(cabeza)?.[1] ?? '';
      return { nombre, metodo, texto: lineas.slice(ini, fin).join('\n') };
    });
  }

  test('cada handler exportado tiene sesión, plataforma, cron o firma', () => {
    const sinPuerta: string[] = [];
    for (const file of rutas()) {
      const content = stripAllComments(readFile(file));
      const todos = bloques(content);
      // Helpers locales con puerta, transitivamente (`GET → procesar → isAuthorizedCron → verifyCronSecret`).
      const helpers = todos.filter((b) => !b.metodo && b.nombre);
      const helpersConPuerta = helpers.filter((b) => PUERTA_RE.test(b.texto)).map((b) => b.nombre);
      for (let cambio = true; cambio; ) {
        cambio = false;
        for (const b of helpers) {
          if (helpersConPuerta.includes(b.nombre)) continue;
          const cuerpo = b.texto.replace(/^[^=({]*/, '');
          if (helpersConPuerta.some((n) => new RegExp(`\\b${n}\\s*\\(`).test(cuerpo))) {
            helpersConPuerta.push(b.nombre);
            cambio = true;
          }
        }
      }
      for (const h of todos.filter((b) => b.metodo)) {
        const directo = PUERTA_RE.test(h.texto) || CERRADO_SIN_ENTRADA_RE.test(h.texto);
        const porHelper = helpersConPuerta.some((n) => new RegExp(`\\b${n}\\b`).test(h.texto.replace(/^[^=({]*/, '')));
        const clave = `${rel(file)} ${h.metodo}`;
        if (!directo && !porHelper && !SIN_PUERTA_PERMITIDA.has(clave)) sinPuerta.push(clave);
      }
    }
    expect(sinPuerta).toEqual([]);
  });

  test('nadie usa createRouteHandlerClient, auth.getSession() ni «la membresía más reciente»', () => {
    const infracciones = rutas()
      .filter((f) => /createRouteHandlerClient|\.auth\.getSession\(|getActiveOrganizationId\(/.test(stripAllComments(readFile(f))))
      .map(rel);
    expect(infracciones).toEqual([]);
  });

  test('Open Finance no devuelve la clave de sesión bancaria y transfer/pay-supplier no llaman al proveedor', () => {
    const links = stripAllComments(readFile(path.join(OPEN_FINANCE, 'links', 'route.ts')));
    expect(links).toMatch(/sinSecretosDeLink/);
    for (const ruta of ['transfer', 'pay-supplier', 'validate-account']) {
      const src = stripAllComments(readFile(path.join(OPEN_FINANCE, ruta, 'route.ts')));
      expect(src).toMatch(/flujoDeshabilitado\(/);
      expect(src).not.toMatch(/initiateTransfer|paySupplier|validateAccount\(/);
    }
  });

  test('cobros QR: la conexión, la organización y la llave de cobro salen del servidor, nunca del body', () => {
    const COBROS = [
      'redeban/create-qr',
      'breb/create-qr',
      'bancolombia/create-qr',
      'bancolombia/wompi/create-qr',
      'bold/create-link',
      'bold/create-pos-payment',
    ];
    const fallos: string[] = [];
    for (const ruta of COBROS) {
      const src = stripAllComments(readFile(path.join(SRC_ROOT, 'app', 'api', 'integrations', ruta, 'route.ts')));
      if (!/\bprepararCobroQr\s*\(/.test(src)) fallos.push(`${ruta}: no llama a prepararCobroQr`);
      if (!/\breadOrgBody(?:<[^(]*>)?\s*\(\s*ctx\s*,\s*request\b/.test(src)) fallos.push(`${ruta}: no llama a readOrgBody(ctx, request)`);
      if (/\b(body|payload)\??\.(connectionId|organizationId|organization_id|keyValue|terminal_serial)\b/.test(src)) {
        fallos.push(`${ruta}: lee conexión, organización, llave o datáfono del body`);
      }
    }
    // Los clientes ya no mandan una conexión que el servidor ignoraría.
    for (const dialogo of ['components/pos/CheckoutDialog.tsx', 'components/pms/checkout/CheckoutDialog.tsx']) {
      const src = stripAllComments(readFile(path.join(SRC_ROOT, dialogo)));
      if (/\bconnectionId\s*:/.test(src)) fallos.push(`${dialogo}: manda connectionId`);
      if (/\bkeyValue\s*:/.test(src)) fallos.push(`${dialogo}: manda la llave Bre-B`);
    }
    expect(fallos).toEqual([]);
  });

  test('webhooks de cobro QR: la sesión se busca por la conexión que firmó, no solo por referencia', () => {
    const SERVICIOS = ['breb/monoService.ts', 'bancolombia/bancolombiaService.ts', 'redeban/redebanService.ts', 'bold/boldService.ts'];
    const fallos: string[] = [];
    for (const s of SERVICIOS) {
      const src = stripAllComments(readFile(path.join(SRC_ROOT, 'lib', 'services', 'integrations', s)));
      const proceso = /async processWebhook\([\s\S]*?\n {2}\}\n/.exec(src)?.[0] ?? '';
      if (!/\bgetQrSessionForWebhook\s*\(\s*connectionId\b/.test(proceso)) fallos.push(`${s}: processWebhook no usa getQrSessionForWebhook(connectionId, …)`);
      if (/from\(\s*['"]payment_qr_sessions['"]\s*\)\s*\.select\(/.test(proceso)) fallos.push(`${s}: processWebhook lee payment_qr_sessions por su cuenta`);
    }
    const sesiones = stripAllComments(readFile(path.join(SRC_ROOT, 'lib', 'services', 'integrations', 'qrShared', 'qrSessionService.ts')));
    const helper = /export async function getQrSessionForWebhook[\s\S]*?\n\}\n/.exec(sesiones)?.[0] ?? '';
    expect(helper).toMatch(/\.eq\(\s*'integration_connection_id'\s*,\s*connectionId\s*\)/);
    expect(helper).toMatch(/\.eq\(\s*'organization_id'\s*,\s*connection\.organization_id\s*\)/);
    expect(fallos).toEqual([]);
  });

  test('credenciales de la organización: permiso y conexión resueltos en el servidor, nunca llaves del body', () => {
    // ruta → permiso exigido (`admin` = `withOrg({ admin: true })`).
    const RUTAS: Record<string, 'COBRO' | 'EDITAR' | 'VER' | 'admin'> = {
      'mercadopago/create-payment': 'COBRO',
      'mercadopago/payment-methods': 'COBRO',
      'payu/create-payment': 'COBRO',
      'payu/banks': 'COBRO',
      'payu/payment-methods': 'COBRO',
      'paypal/create-order': 'COBRO',
      'paypal/capture-order': 'COBRO',
      'stripe/create-payment': 'COBRO',
      'stripe/checkout-session': 'COBRO',
      'wompi/create-transaction': 'COBRO',
      'wompi/institutions': 'COBRO',
      'meta/send-event': 'EDITAR',
      'tiktok/send-event': 'EDITAR',
      'google-ads/upload-audience': 'EDITAR',
      'google-ads/upload-conversion': 'EDITAR',
      'google-ads/campaigns': 'VER',
      'sendgrid/bounces': 'VER',
      'sendgrid/stats': 'VER',
      'sendgrid/templates': 'VER',
      'mercadopago/health-check': 'admin',
      'payu/health-check': 'admin',
      'paypal/health-check': 'admin',
      'stripe/health-check': 'admin',
      'wompi/health-check': 'admin',
      'sendgrid/health-check': 'admin',
      'meta/health-check': 'admin',
      'tiktok/health-check': 'admin',
      'google-ads/health-check': 'admin',
      'tripadvisor/health-check': 'admin',
      'webhook-health': 'admin',
      'credential-rotation': 'admin',
      'whatsapp/oauth/callback': 'admin',
    };
    const fallos: string[] = [];
    for (const [ruta, permiso] of Object.entries(RUTAS)) {
      const src = stripAllComments(readFile(path.join(INTEGRACIONES, ruta, 'route.ts')));
      if (!/\breadOrgBody(?:<[^(]*>)?\s*\(\s*ctx\s*,\s*request\b/.test(src)) fallos.push(`${ruta}: no llama a readOrgBody(ctx, request)`);
      if (permiso === 'admin') {
        if (!/\}\s*,\s*\{\s*admin:\s*true\s*\}\s*\)\s*;/.test(src)) fallos.push(`${ruta}: no exige administración`);
      } else if (!new RegExp(`\\bexigirPermiso\\(\\s*ctx\\s*,\\s*PERMISO_(?:INTEGRACIONES_)?${permiso}\\b`).test(src)) {
        fallos.push(`${ruta}: no exige el permiso ${permiso}`);
      }
      // Si la ruta recibe una conexión, la verifica contra la organización.
      if (/connection_?[iI]d/.test(src) && ruta !== 'webhook-health' && ruta !== 'credential-rotation' && ruta !== 'whatsapp/oauth/callback') {
        if (!/\bconexionDelProveedor\s*\(/.test(src)) fallos.push(`${ruta}: no verifica la conexión con conexionDelProveedor`);
      }
      // Llaves del body: solo en la prueba de credenciales SIN guardar de un health-check.
      if (permiso !== 'admin' && /\b(body|payload)\??\.(secret_key|access_token|api_key|api_login|client_id|client_secret|apiKey|is_sandbox|is_test|organization_id|organizationId)\b/.test(src)) {
        fallos.push(`${ruta}: lee llaves, ambiente u organización del body`);
      }
      // Las credenciales se leen con el cliente de servidor, no con el de navegador (anónimo en el servidor).
      if (/\.getCredentials\(\s*[\w.]+\s*\)/.test(src)) fallos.push(`${ruta}: getCredentials sin cliente de servidor`);
    }
    expect(fallos).toEqual([]);
  });

  test('webhooks de proveedores: fail-closed (401) y sin token de suscripción por defecto', () => {
    const WEBHOOKS = ['mercadopago', 'payu', 'paypal', 'stripe', 'wompi', 'meta', 'tiktok', 'bold', 'breb', 'bancolombia', 'redeban'];
    const fallos: string[] = [];
    for (const w of WEBHOOKS) {
      const src = stripAllComments(readFile(path.join(INTEGRACIONES, w, 'webhook', 'route.ts')));
      if (!/status:\s*401\b/.test(src)) fallos.push(`${w}: no responde 401 sin firma válida`);
    }
    for (const file of rutas()) {
      const src = stripAllComments(readFile(file));
      if (/process\.env\.\w*VERIFY_TOKEN\w*\s*\|\|\s*['"`]/.test(src)) fallos.push(`${rel(file)}: token de verificación por defecto`);
    }
    const inbound = stripAllComments(readFile(path.join(INTEGRACIONES, 'whatsapp', 'qr', 'inbound', 'route.ts')));
    if (/if\s*\(\s*expectedKey\s*\)/.test(inbound)) fallos.push('whatsapp/qr/inbound: la apikey de Evolution vuelve a ser opcional');
    expect(fallos).toEqual([]);
  });

  test('webhook de Wompi: conexión por la firma, sesión QR por conexión + referencia y columnas reales', () => {
    const src = stripAllComments(readFile(path.join(INTEGRACIONES, 'wompi', 'webhook', 'route.ts')));
    expect(src).toMatch(/\bverificarChecksumWompi\s*\(/);
    expect(src).toMatch(/\bgetQrSessionForWebhook\s*\(\s*f\.id\s*,\s*reference\s*\)/);
    expect(src).toMatch(/\bconfirmQrPayment\s*\(/);
    // `payment_qr_sessions.external_payment_id`, `payments.external_id` y `payments.metadata` no existen.
    expect(src).not.toMatch(/external_payment_id|\bexternal_id\s*:|\bmetadata\s*:/);
    // La organización no se deduce de la referencia (`GO-<org>-…`; las del POS son `POS-<ts>-<org>`).
    expect(src).not.toMatch(/reference\w*\.split\(/i);
  });
});

/**
 * 28. Documentos impresos y exportados: ni pesos fijos ni el formateador que
 * los supone. Regla del dueño (2026-09-23): los montos van en la moneda del
 * documento o, en su defecto, en la moneda base de la organización
 * (`src/lib/services/monedaOrganizacion.ts`), con el locale de su país
 * (`src/lib/utils/moneda.ts`). Un literal 'COP' en un generador es exactamente
 * el bug que se corrigió: una organización mexicana recibía facturas en pesos
 * colombianos.
 */
describe('28. Generadores de documentos: sin moneda fija', () => {
  const PRINT_AGENT = path.join(REPO_ROOT, 'print-agent', 'src', 'printing');

  /** Generadores de PDF, tickets, recibos, guías, estados de cuenta y exportaciones. */
  const GENERADORES = [
    'lib/services/pdfService.ts',
    'app/api/facturas-venta/[id]/pdf/route.ts',
    // Motor único de documentos (fase 2). `app/api/pdf/invoice` se borró: HTML
    // armado con el body y ningún llamador.
    'app/api/documentos/[tipo]/[id]/route.ts',
    'lib/documents/formato.ts',
    'lib/documents/render/carta.ts',
    'lib/documents/render/comun.ts',
    'lib/documents/render/termico.ts',
    'lib/documents/server/base.ts',
    'lib/documents/server/cargadores/ventas.ts',
    'lib/documents/server/cargadores/cotizacion.ts',
    'lib/documents/server/cargadores/compras.ts',
    'lib/documents/server/cargadores/pagos.ts',
    'lib/documents/server/cargadores/estadoCuenta.ts',
    'lib/documents/server/cargadores/estadoCuentaProveedor.ts',
    'lib/documents/server/cargadores/estadoCuentaProveedor.ts',
    'lib/documents/server/cargadores/cajas.ts',
    // `lib/services/reportes/pdfExportService.ts` se retiró (2026-09-30): el PDF
    // de un reporte y el del cierre los arma el motor único
    // (`app/api/documentos/[tipo]/[id]/route.ts`, ya en esta lista). Excel y CSV
    // de un reporte se arman en el cliente con `exportarTabla.ts`, sin jsPDF.
    'lib/services/inicio/dashboardSectionExport.ts',
    'lib/services/printService.ts',
    'lib/services/printJobsService.ts',
    'lib/services/mobileEscposAdapter.ts',
    'lib/services/parkingTicketService.ts',
    'lib/services/crm/proposalNarrative.ts',
    'components/parking/sesiones/SessionReceipt.tsx',
    // `components/pos/cajas/ReportGenerator.tsx` se retiró (2026-09-24): el reporte de caja lo arma
    // el motor único (`lib/documents/server/cargadores/cajas.ts`, ya en esta lista).
    'components/pos/cajas/historialCajas.ts',
    'components/pos/configuracion/impresiones/sampleData.ts',
    'components/transporte/envios/shipmentLabelPrinter.ts',
    'components/crm/propuestas/ProposalPrintView.tsx',
    // `components/finanzas/facturas-venta/id/DetalleFactura.tsx` se retiró (2026-09-28, paso 7 del POS):
    // el carrito con deuda muestra `facturas-venta/detalle/DetalleFacturaVenta.tsx`, que no genera
    // documentos en el navegador (los PDFs van por el motor único).
    'components/finanzas/cotizaciones/id/DetalleCotizacion.tsx',
    'components/finanzas/facturas-compra/id/DetalleFacturaCompra.tsx',
    'components/finanzas/cuentas-por-pagar/id/service.ts',
    // `components/finanzas/cuentas-por-cobrar/id/CuentaPorCobrarDetailPage.tsx` se retiró (2026-09-24):
    // el detalle nuevo de CxC no genera documentos; el estado de cuenta lo arma el motor único.
    'components/finanzas/cuentas-por-pagar/id/CuentaPorPagarDetailPage.tsx',
    'components/finanzas/egresos/EgresoDetalle.tsx',
    'components/finanzas/ingresos/IngresoDetalle.tsx',
    // Ronda 3 de Finanzas: el detalle de transferencia pasó a Tesorería (comprobante en texto).
    'components/finanzas/tesoreria/transferencias/TransferenciaDetalle.tsx',
    'app/app/parking/sesiones/[id]/page.tsx',
    'app/app/pos/pedidos-online/page.tsx',
  ];

  /**
   * Allow-list de 'COP' literal, cada una con su motivo:
   * - money.ts (plantillas del agente): tabla de monedas SIN decimales
   *   (COP, CLP) para cuando el payload no trae `currencyDecimals`. No elige la
   *   moneda: solo sabe cuántos decimales tiene.
   * - mobileEscposAdapter.ts: lista de monedas que se escriben con «$» (el único
   *   símbolo seguro en CP437). Tampoco elige la moneda.
   */
  const PERMITIDOS_COP = new Set(['print-agent/printing/money.ts', 'lib/services/mobileEscposAdapter.ts']);

  function archivos(): Array<{ nombre: string; ruta: string }> {
    const fijos = GENERADORES.map((r) => ({ nombre: r, ruta: path.join(SRC_ROOT, r) }));
    const secciones = walkDir(path.join(SRC_ROOT, 'components', 'inicio', 'sections')).map((f) => ({ nombre: rel(f), ruta: f }));
    const agente = fs
      .readdirSync(PRINT_AGENT)
      .filter((f) => f.endsWith('.ts'))
      .map((f) => ({ nombre: `print-agent/printing/${f}`, ruta: path.join(PRINT_AGENT, f) }));
    return [...fijos, ...secciones, ...agente];
  }

  test('la lista de generadores existe (si se mueve un archivo, se actualiza aquí)', () => {
    const faltan = GENERADORES.filter((r) => !fs.existsSync(path.join(SRC_ROOT, r)));
    expect(faltan).toEqual([]);
  });

  test("ningún generador cablea 'COP' (salvo la allow-list documentada)", () => {
    const infracciones: string[] = [];
    for (const { nombre, ruta } of archivos()) {
      if (PERMITIDOS_COP.has(nombre)) continue;
      const codigo = stripAllComments(readFile(ruta));
      codigo.split('\n').forEach((linea, i) => {
        if (/['"`]COP['"`]/.test(linea)) infracciones.push(`${nombre}:${i + 1}: ${linea.trim().slice(0, 100)}`);
      });
    }
    expect(infracciones).toEqual([]);
  });

  test('ningún generador importa formatCurrency de @/utils/Utils (supone COP y es-CO)', () => {
    const infracciones = archivos()
      .filter(({ ruta }) => /import\s*\{[^}]*\bformatCurrency\b[^}]*\}\s*from\s*['"]@\/utils\/Utils['"]/.test(readFile(ruta)))
      .map(({ nombre }) => nombre);
    expect(infracciones).toEqual([]);
  });

  test('ningún generador pega un «$» fijo delante de un importe interpolado', () => {
    // `$${total.toLocaleString()}` supone que la moneda se escribe con «$» y con
    // separadores colombianos. mobileEscposAdapter lo hace a propósito, solo
    // para las monedas de MONEDAS_CON_PESO.
    const infracciones: string[] = [];
    for (const { nombre, ruta } of archivos()) {
      if (nombre === 'lib/services/mobileEscposAdapter.ts') continue;
      stripAllComments(readFile(ruta))
        .split('\n')
        .forEach((linea, i) => {
          if (/\$\$\{[^}]*toLocaleString/.test(linea)) infracciones.push(`${nombre}:${i + 1}`);
        });
    }
    expect(infracciones).toEqual([]);
  });
});

/**
 * 28b. Moneda fija en TODO el código, no solo en los generadores: una escritura
 * `currency: 'COP'` (pago, factura, empleo…), un respaldo `x || 'COP'`, un
 * `useState('COP')` de formulario o un `formatCurrency(x, 'COP')` de pantalla
 * son el mismo bug que el caso 28 (2026-09-24). La moneda sale del documento o
 * de la organización: `resolveOrgCurrency` / `useMonedaOrganizacion`, y en la
 * base el trigger `trg_00_moneda_base_por_defecto` rellena la moneda de un
 * documento creado sin ella.
 *
 * Cualquier literal 'COP' fuera de comentarios cuenta. Allow-list por archivo,
 * cada uno con su motivo; una entrada que ya no tiene el literal hace fallar el
 * segundo test (la lista no puede crecer en silencio ni quedarse vieja).
 */
describe('28b. Sin moneda fija en escrituras ni pantallas', () => {
  const PERMITIDOS_COP_GLOBAL: Record<string, string> = {
    // Fuente única y formateo: tablas de país → moneda y de decimales.
    'lib/services/monedaOrganizacion.ts': 'MONEDA_POR_PAIS (CO → COP), espejo de la función SQL',
    'lib/utils/moneda.ts': 'SIN_DECIMALES: cuántos decimales tiene la moneda, no cuál es',
    'lib/hooks/useOrgCurrency.ts': 'marcador inicial mientras llega la respuesta (resuelta = false)',
    'utils/Utils.ts': 'formatCurrency (deprecado de hecho) conserva su firma; sus usos se vigilan aparte',
    'lib/services/mobileEscposAdapter.ts': 'MONEDAS_CON_PESO: monedas que se imprimen con «$» en CP437',
    'lib/ai/agent/tools/documentos.ts': 'sinDecimales (tabla de decimales) y defaults de firma; ctx.currency llega siempre de resolveOrgCurrency',
    'lib/ai/agent/systemPrompt.ts': 'default de firma; ctx.currency llega siempre de resolveOrgCurrency (ai-assistant/stream y execute-action)',

    // Catálogos y datos de muestra: listan monedas, no eligen la del documento.
    'lib/services/hrmConfigService.ts': 'catálogo de respaldo de países y monedas (getAvailableCountries/Currencies)',
    'lib/services/pmsSettingsService.ts': 'catálogo de opciones del selector; el default sale de resolveOrgCurrency',
    'lib/services/integrations/tripadvisor/tripadvisorConfig.ts': 'tabla de códigos ISO que acepta TripAdvisor',
    'lib/services/crm/email/variables.ts': 'valor de EJEMPLO que ve el editor de plantillas',
    'lib/services/crm/email/variablesContext.ts': 'contexto de MUESTRA para previsualizar plantillas',

    // Rieles de pago que solo operan en pesos colombianos: la moneda es la del riel.
    'lib/services/integrations/qrShared/cobroQrServidor.ts': 'MONEDA_RIELES_QR: Bre-B, Redeban, Bancolombia, Wompi QR y Bold solo cobran en COP (las rutas create-qr/create-link/create-pos-payment la importan)',
    'app/api/integrations/wompi/create-transaction/route.ts': 'Wompi: solo COP',
    'lib/services/integrations/bold/boldTypes.ts': 'Bold: solo COP',
    'lib/services/integrations/wompi/wompiTypes.ts': 'Wompi: solo COP',
    'lib/services/integrations/redeban/redebanService.ts': 'Redeban: solo COP',
    'lib/services/integrations/payfac/payoutService.ts': 'dispersiones payfac: solo COP',
    // Salieron (2026-11-07, Finanzas ronda 2, frente B): dispersiones y cobros QR
    // usan la moneda de cada fila (`organization_payouts.currency`,
    // `payment_qr_sessions.currency`) con la de la organización de respaldo.
    'components/shared/QrPaymentDialog.tsx': 'diálogo de cobro QR (Bold, Bancolombia, Redeban, Bre-B): solo COP',
    'components/pms/checkout/CheckoutDialog.tsx': 'solo el cobro QR del folio (rieles COP); los importes van en la moneda base',
    // paymentInitiationService.ts salió de la lista (2026-09-24, compras y CxP F11): el pago a
    // proveedor ya usa la moneda de la factura o la base de la organización, no 'COP' fijo.
    'lib/services/integrations/openFinance/openFinanceService.ts': 'moneda que reporta el agregador bancario',
    'lib/services/integrations/openFinance/balanceService.ts': 'moneda que reporta el agregador bancario',
    'lib/services/integrations/openFinance/treasuryService.ts': 'moneda de la cuenta del agregador bancario',

    // DEUDA conocida (2026-09-24). Cada una con el motivo por el que no se
    // corrigió en la ronda de moneda. Al corregirla, se borra de aquí (el
    // segundo test obliga).
    'components/finanzas/contabilidad/ContabilidadService.ts': 'DEUDA: respaldo COP del asiento; el archivo lo editaba otra sesión',
    'components/finanzas/contabilidad/ReportesContablesService.ts': 'DEUDA: getExchangeRate trata COP como base; openFinanceYMonedas.test.ts fija ese contrato',
    'components/pos/CheckoutDialog.tsx': 'DEUDA: respaldo COP del cobro QR/propina; 48 errores de lint previos sin tsc por archivo',
    'app/api/pos/display/bootstrap/route.ts': 'DEUDA: pantalla del cliente; lee is_base sin la cadena de resolveOrgCurrency',
    'components/pos-display/logic.ts': 'DEUDA: respaldo de la pantalla del cliente',
    'lib/pos/display/emitter.ts': 'DEUDA: respaldo de la pantalla del cliente',
    'lib/pos/display/posDisplay.ts': 'DEUDA: respaldo de la pantalla del cliente',
    'lib/pos/display/projection.ts': 'DEUDA: respaldo de la pantalla del cliente',
    'lib/services/integrations/booking/bookingContentService.ts': 'DEUDA: moneda del XML de Booking con respaldo COP',
    'lib/services/integrations/meta/metaMarketingConfig.ts': 'DEUDA: default de firma; la ruta ya pasa la moneda resuelta',
    'lib/services/integrations/meta/metaMarketingService.ts': 'DEUDA: defaults de firma; en edición por la sesión de integraciones Meta/TikTok',
    'lib/services/integrations/tiktok/tiktokMarketingConfig.ts': 'DEUDA: default de firma; la ruta ya pasa la moneda resuelta',
    'lib/services/integrations/tiktok/tiktokMarketingService.ts': 'DEUDA: defaults de firma; en edición por la sesión de integraciones Meta/TikTok',
  };

  function codigoSinComentarios(ruta: string): string[] {
    return stripAllComments(readFile(ruta)).split('\n');
  }

  const fuentes = () =>
    walkDir(SRC_ROOT)
      // Filtro propio: testerR4 (caso 21) prohíbe el helper de exclusión aquí.
      .filter((f) => !/__tests__|\.test\.|\.spec\./.test(f.replace(/\\/g, '/')));

  test("ningún archivo cablea 'COP' (salvo la allow-list documentada)", () => {
    const infracciones: string[] = [];
    for (const f of fuentes()) {
      const nombre = rel(f);
      if (PERMITIDOS_COP_GLOBAL[nombre]) continue;
      codigoSinComentarios(f).forEach((linea, i) => {
        if (/['"`]COP['"`]/.test(linea)) infracciones.push(`${nombre}:${i + 1}: ${linea.trim().slice(0, 110)}`);
      });
    }
    expect(infracciones).toEqual([]);
  });

  test('la allow-list no tiene entradas viejas', () => {
    const viejas = Object.keys(PERMITIDOS_COP_GLOBAL).filter((nombre) => {
      const ruta = path.join(SRC_ROOT, nombre);
      return !fs.existsSync(ruta) || !codigoSinComentarios(ruta).some((l) => /['"`]COP['"`]/.test(l));
    });
    expect(viejas).toEqual([]);
  });
});

/**
 * 29. Sesión verificada (GO-sec, auditoría 2026-09-24).
 *
 * El middleware aceptaba la cookie de sesión con el JWT DECODIFICADO sin
 * verificar la firma (`decodeJwt` de jose): una cookie inventada con cualquier
 * `sub` pasaba la protección de rutas. Ahora la sesión se verifica en
 * `src/lib/auth/verificarTokenAcceso.ts` (secreto local, JWKS o Auth) y este
 * guardarraíl impide volver atrás:
 *  - ni el middleware ni ninguna ruta (`src/app/**`) decodifica un JWT sin
 *    verificar (`decodeJwt`, `jwt-decode`, `jwtDecode`, `split('.')[1]`);
 *  - el middleware no importa nada de `jose`: verifica con `verificarTokenAcceso`;
 *  - dentro del verificador, la lectura sin verificar está en UN solo helper y
 *    se usa en los DOS sitios documentados (tras confirmar con Auth y la
 *    excepción del escritorio). Una tercera llamada es una regresión.
 */
describe('29. Sesión verificada: nada decodifica un JWT sin verificar en el middleware ni en rutas', () => {
  const DECODIFICAR_SIN_VERIFICAR_RE = /\bdecodeJwt\s*\(|\bjwtDecode\b|['"]jwt-decode['"]|\.split\(\s*['"]\.['"]\s*\)\s*\[\s*1\s*\]/;
  const MIDDLEWARE = path.join(SRC_ROOT, 'middleware.ts');
  const VERIFICADOR = path.join(SRC_ROOT, 'lib', 'auth', 'verificarTokenAcceso.ts');

  test('el middleware verifica con verificarTokenAcceso y no importa jose', () => {
    const src = stripAllComments(readFile(MIDDLEWARE));
    expect(src).not.toMatch(DECODIFICAR_SIN_VERIFICAR_RE);
    expect(src).not.toMatch(/from\s+['"]jose['"]/);
    expect(src).toMatch(/from\s+['"]@\/lib\/auth\/verificarTokenAcceso['"]/);
    expect(src).toMatch(/await\s+verificarTokenAcceso\s*\(/);
  });

  test('ninguna ruta ni página de src/app decodifica un JWT sin verificar', () => {
    const infracciones = walkDir(path.join(SRC_ROOT, 'app'))
      .filter((f) => !f.includes(`${path.sep}__tests__${path.sep}`))
      .filter((f) => DECODIFICAR_SIN_VERIFICAR_RE.test(stripAllComments(readFile(f))))
      .map(rel);
    expect(infracciones).toEqual([]);
  });

  test('en el verificador, la lectura sin verificar vive en un helper y solo en sus dos usos documentados', () => {
    const src = stripAllComments(readFile(VERIFICADOR));
    expect((src.match(/\bdecodeJwt\s*\(/g) ?? []).length).toBe(1);
    expect(src).toMatch(/function leerPayloadSinVerificar\([^)]*\)[^{]*\{\s*try\s*\{\s*return decodeJwt\(/);
    // 1 definición + 2 usos: verificarConServidorAuth y sesionHeredadaSoloEscritorio.
    expect((src.match(/\bleerPayloadSinVerificar\s*\(/g) ?? []).length).toBe(3);
    // La verificación local exige el algoritmo: nada de aceptar el `alg` que traiga el token.
    expect(src).toMatch(/algorithms:\s*\[\s*'HS256'\s*\]/);
  });

  test('la excepción del escritorio exige la marca del servidor embebido y localhost', () => {
    const src = stripAllComments(readFile(VERIFICADOR));
    const cuerpo = /export function esServidorEmbebidoEscritorio[\s\S]*?\n\}/.exec(src)?.[0] ?? '';
    expect(cuerpo).toMatch(/GOADMIN_DESKTOP_EMBEDDED\s*!==\s*'1'/);
    expect(cuerpo).toMatch(/localhost/);
  });
});

/**
 * 30. Cola de facturación electrónica: el navegador solo lee (GO-sec, 2026-09-24).
 *
 * La RLS de `electronic_invoicing_jobs`/`_events` dejaba escribir a cualquier
 * miembro (crear jobs, cambiar estados, quitar una retención) y el navegador
 * escribía ahí. Ahora es de solo lectura (migración 20260925120000) y las
 * escrituras son del servidor: la cola (`colaFacturacion.server.ts`, service
 * role), las funciones SECURITY DEFINER y `/api/factus/jobs`, que reintenta o
 * cancela con `fn_einvoicing_accion_manual` tras `withOrg` + permiso.
 */
describe('30. Cola de facturación electrónica: nada fuera del servidor la escribe', () => {
  const ESCRITURA_COLA_RE = /\.from\(\s*['"]electronic_invoicing_(?:jobs|events)['"]\s*\)\s*\.(?:insert|update|upsert|delete)\s*\(/;

  test('ningún archivo de cliente (fuera de src/app/api y *.server.ts) escribe la cola', () => {
    const infracciones = walkDir(SRC_ROOT)
      .filter((f) => !f.includes(`${path.sep}__tests__${path.sep}`))
      .filter((f) => !f.includes(`${path.sep}app${path.sep}api${path.sep}`))
      .filter((f) => !/\.server\.ts$/.test(f))
      .filter((f) => ESCRITURA_COLA_RE.test(stripAllComments(readFile(f)).replace(/\s+/g, ' ')))
      .map(rel);
    expect(infracciones).toEqual([]);
  });

  test('/api/factus/jobs escribe solo con fn_einvoicing_accion_manual, no con la sesión del usuario', () => {
    const src = stripAllComments(readFile(path.join(SRC_ROOT, 'app', 'api', 'factus', 'jobs', 'route.ts')));
    expect(src.replace(/\s+/g, ' ')).not.toMatch(ESCRITURA_COLA_RE);
    expect(src).toMatch(/rpc\(\s*'fn_einvoicing_accion_manual'/);
    expect(src).toMatch(/p_organization_id:\s*ctx\.organizationId/);
    expect(src).toMatch(/p_actor:\s*ctx\.userId/);
  });

  test('la migración deja la RLS de la cola en solo lectura y la función solo para service_role', () => {
    const sql = readFile(path.join(REPO_ROOT, 'supabase', 'migrations', '20260925120000_einvoicing_cola_escritura_solo_servidor.sql'));
    expect(sql).toMatch(/create policy electronic_invoicing_jobs_select_miembros[\s\S]*?for select[\s\S]*?to authenticated/);
    expect(sql).toMatch(/create policy electronic_invoicing_events_select_miembros[\s\S]*?for select[\s\S]*?to authenticated/);
    expect(sql).toMatch(/drop policy if exists electronic_invoicing_jobs_org_isolation/);
    expect(sql).toMatch(/revoke insert, update, delete, truncate, references, trigger on public\.electronic_invoicing_jobs from anon, authenticated/);
    expect(sql).toMatch(/revoke all on function public\.fn_einvoicing_accion_manual\(uuid, integer, text, uuid\) from public, anon, authenticated/);
    // Ninguna sentencia de la migración quita una retención (los comentarios sí la mencionan).
    expect(sql.replace(/--.*$/gm, '')).not.toMatch(/hold_reason\s*=\s*null/);
    expect(fs.existsSync(path.join(REPO_ROOT, 'supabase', 'rollbacks', '20260925120000_einvoicing_cola_escritura_solo_servidor_rollback.sql'))).toBe(true);
  });
});

/**
 * 31. Toda ruta de `src/app/api/**` pasa por una puerta del servidor (GO-sec,
 * auditoría 2026-09-24).
 *
 * El middleware no basta: excluye prefijos enteros (`/api/stripe/`, webhooks,
 * crons…) y cada exclusión es una ruta que se defiende sola o no se defiende.
 * Así cayeron `stripe/transfer-payment-method` (mover las tarjetas de
 * cualquier cliente de Stripe), `stripe/confirm-plan-change` (cambiar el plan
 * de otra organización), `super-admin-cleanup` (borrar membresías ajenas),
 * `sessions` (sesión sin verificar) y, detrás del middleware pero sin mirar la
 * organización, `organization/members` (meterse de admin en cualquier
 * organización) y `subscriptions/billing-portal`.
 *
 * Cada handler exportado (GET/POST/PUT/PATCH/DELETE), directamente o por un
 * helper local (transitivo), llama a una puerta:
 *   - sesión: `withOrg`, `getServerOrgContext(For)`, `contextoDeFacturacion`,
 *     `requireSessionUser`, `withWhatsAppRoute`, o `getServerUserClient()` +
 *     `.auth.getUser()` (verificado por Auth; NO `createClient` sin cookies,
 *     que es exactamente la «sesión» falsa que tenía `create-subscription`);
 *   - plataforma: `withPlatformAdmin`, `requirePlatformAdmin`;
 *   - cron / servidor a servidor: `withCron`, `verifyCronSecret`,
 *     `verifyWebOrdersSecret`;
 *   - firma: `constructEvent`, `constructWebhookEvent`, `verifyTwilio*`,
 *     `verifyMetaSignature`, `verifyResendWebhook`, `safeEqual`;
 *   - pantalla del POS: `authenticateDisplayRequest`, `resolveDisplayActor`,
 *     `requireDisplayToken`; feed de catálogo: `validateFeedToken`.
 * O no lee nada de la petición y responde 401 (`CERRADO_SIN_ENTRADA_RE`).
 *
 * `integrations/**` queda fuera: lo vigila el caso 27b (zona de la sesión de
 * integraciones, con sus propias puertas).
 *
 * `SIN_PUERTA` es la allow-list documentada: rutas públicas POR DISEÑO o que
 * verifican dentro de un servicio. Si una entrada gana puerta o desaparece, el
 * segundo test pide quitarla. Una reexportación de handler (`export { POST }
 * from`) esconde el cuerpo: solo se admite en la allow-list.
 */
describe('31. Toda ruta de src/app/api pasa por una puerta del servidor', () => {
  const API = path.join(SRC_ROOT, 'app', 'api');
  const INTEGRACIONES = path.join(API, 'integrations');
  // `resolverObjetivoModulos` (F-76, src/lib/security/modulosObjetivo.ts) es una
  // puerta, no una excepción: resuelve la sesión con `getServerOrgContext` y la
  // plataforma con `isPlatformAdmin` (fn_is_platform_admin). Que no se pueda
  // vaciar por dentro lo vigila src/app/api/modules/__tests__/
  // guardarrailServiceRoleModulos.test.ts («el resolutor: sesión primero…»).
  // `autenticarKiosco` (Marcación M1, src/lib/services/hrm/kioscoService.server.ts):
  // la tablet o el lector de escritorio no tienen sesión; autentican con la clave
  // del equipo (Bearer, SHA-256, 401 uniforme, límite por IP) y la organización sale
  // del equipo registrado. Mismo esquema que `authenticateDisplayRequest`. Lo vigila
  // además src/lib/hrm/kiosco/__tests__/contratoKiosco.test.ts.
  const PUERTA_RE = /\b(withOrg|getServerOrgContext|getServerOrgContextFor|contextoDeFacturacion|requireSessionUser|withWhatsAppRoute|withPlatformAdmin|requirePlatformAdmin|resolverObjetivoModulos|withCron|verifyCronSecret|verifyWebOrdersSecret|constructEvent|constructWebhookEvent|verifyTwilioWebhook|verifyTwilioRequest|verifyTwilioUrlSignature|verifyMetaSignature|verifyResendWebhook|safeEqual|authenticateDisplayRequest|resolveDisplayActor|requireDisplayToken|validateFeedToken|autenticarKiosco)\s*\(/;
  const SESION_USUARIO_RE = /\bgetServerUserClient\s*\(\s*\)[\s\S]*?\.auth\.getUser\s*\(/;
  const CERRADO_SIN_ENTRADA_RE = /^export\s+(?:async\s+)?function\s+(?:GET|POST|PUT|PATCH|DELETE)\s*\(\s*\)[\s\S]*status:\s*401\b/;
  const HANDLER_RE = /^export\s+(?:const|async\s+function|function)\s+(GET|POST|PUT|PATCH|DELETE)\b/;
  const REEXPORT_RE = /^export\s*\{[^}]*\b(GET|POST|PUT|PATCH|DELETE)\b[^}]*\}\s*from\s*['"][^'"]+['"]/m;
  const TOP_RE = /^(export\s|async function |function |const |let )/;

  /** `ruta MÉTODO` (o `ruta REEXPORT`) → por qué no necesita puerta en el handler. */
  const SIN_PUERTA = new Map<string, string>([
    ['app/api/auth/acceso/route.ts POST', 'pública: es el inicio de sesión (aún no hay sesión); mensaje único de credenciales, bloqueo 15 min tras 5 fallos por cuenta+IP o 20 por IP (fn_acceso_*), límite general por IP (acceso v3, fase 5)'],
    ['app/api/auth/accept-invitation/route.ts POST','pública: crea la cuenta del invitado; valida el código con validate_invitation_by_code y solo cuentas nuevas/huérfanas (estadoCuentaInvitacion)'],
    ['app/api/auth/registro/route.ts POST', 'pública: paso 1 del registro (aún no hay cuenta); respuesta uniforme exista o no el correo; política de contraseña y límite por IP y por correo (acceso v3, v2-6/v2-8)'],
    ['app/api/auth/reenviar-confirmacion/route.ts POST', 'pública: reenvía el correo de confirmación; respuesta uniforme exista o no la cuenta; límite por IP y por correo (acceso v3, R1/v2-6)'],
    ['app/api/auth/reenviar-confirmacion/route.ts POST', 'pública: reenvía el correo de confirmación; respuesta uniforme exista o no la cuenta; límite por IP y por correo (acceso v3, R1/v2-6)'],
    ['app/api/auth/invite/context/route.ts GET', 'pública: se abre desde el correo con el código; límite por IP'],
    ['app/api/auth/invite/resend/route.ts POST', 'pública: reenvía el enlace validando contra invitations; límite por IP y por correo'],
    ['app/api/auth/native-callback/route.ts GET', 'puente OAuth de la app móvil: solo redirige al esquema de la app, no lee ni escribe datos'],
    ['app/api/coupons/validate/route.ts POST', 'detrás del middleware (sesión verificada); solo consulta el catálogo de cupones de la plataforma, sin datos de un tenant'],
    ['app/api/crm/contracts/webhook/route.ts REEXPORT', 'reexporta el POST de crm/webhooks/documenso (firma verificada allí)'],
    ['app/api/crm/webhooks/documenso/route.ts POST', 'la firma se verifica dentro de processDocumensoWebhook (contractService, fail-closed)'],
    ['app/api/crm/webhooks/stripe/route.ts POST', 'la firma se verifica dentro de processStripeWebhook (stripePaymentLinkService, constructEvent)'],
    ['app/api/csrf/route.ts GET', 'emite el token CSRF del navegador; no lee ni devuelve datos'],
    ['app/api/email/webhook/route.ts POST', 'verifyResendWebhook dentro de crm/email/webhookService (caso 7)'],
    ['app/api/modules/public/route.ts GET', 'catálogo público de módulos para el registro; sin datos de un tenant'],
    ['app/api/pms/ical/[token]/route.ts GET', 'feed iCal público: el token secreto (≥ 32 caracteres) de la conexión es la credencial'],
    ['app/api/pos/display/pair/route.ts POST', 'canje del código de emparejamiento de un solo uso con límite de intentos (caso 5, pantalla del POS)'],
    ['app/api/hrm/kiosco/vinculo/route.ts POST', 'código de vinculación del kiosco de Marcación (M1): el equipo sin vincular manda el SHA-256 de su clave y recibe un código de 10 min; límite por IP (checkRateLimit) y 20 por IP en la base; no devuelve datos de ninguna organización'],
    ['app/api/pricing/enterprise/route.ts GET', 'precios públicos del plan Enterprise; sin datos de un tenant'],
    ['app/api/stripe/setup-intent/route.ts POST', 'paso de tarjeta del alta, sin cuenta aún: siempre un cliente de Stripe nuevo de alta (clienteDeAlta.ts) y límite por IP'],
    ['app/api/stripe/setup-intent/route.ts GET', 'solo SetupIntents del alta cuyo cliente sigue pendiente (esClienteDeAltaPendiente); límite por IP'],
    ['app/api/super-admin-access/route.ts POST', 'canje de un token uuid de un solo uso (atómico, 5 min) emitido por go-admin-super para un platform_admin activo'],
    ['app/api/webhooks/facebook/[channelId]/route.ts POST', 'firma X-Hub-Signature-256 obligatoria con metaMessagingService.verifySignature (401 sin secreto o con firma mala); además el middleware la cubre'],
    ['app/api/webhooks/instagram/[channelId]/route.ts POST', 'ídem Facebook'],
  ]);

  function bloques(content: string): Array<{ nombre: string; metodo: string | null; texto: string }> {
    const lineas = content.split(/\r?\n/);
    const inicios: number[] = [];
    lineas.forEach((l, i) => {
      if (TOP_RE.test(l)) inicios.push(i);
    });
    return inicios.map((ini, k) => {
      const fin = k + 1 < inicios.length ? inicios[k + 1] : lineas.length;
      const cabeza = lineas[ini];
      return {
        nombre: /(?:function|const|let)\s+(\w+)/.exec(cabeza)?.[1] ?? '',
        metodo: HANDLER_RE.exec(cabeza)?.[1] ?? null,
        texto: lineas.slice(ini, fin).join('\n'),
      };
    });
  }

  const tienePuerta = (texto: string) => PUERTA_RE.test(texto) || SESION_USUARIO_RE.test(texto);

  /** Handlers sin puerta (`ruta MÉTODO`) de un archivo ya sin comentarios. */
  function sinPuertaEn(relPath: string, content: string): string[] {
    const todos = bloques(content);
    const helpers = todos.filter((b) => !b.metodo && b.nombre);
    const conPuerta = helpers.filter((b) => tienePuerta(b.texto)).map((b) => b.nombre);
    for (let cambio = true; cambio; ) {
      cambio = false;
      for (const b of helpers) {
        if (conPuerta.includes(b.nombre)) continue;
        const cuerpo = b.texto.replace(/^[^=({]*/, '');
        if (conPuerta.some((n) => new RegExp(`\\b${n}\\s*\\(`).test(cuerpo))) {
          conPuerta.push(b.nombre);
          cambio = true;
        }
      }
    }
    const fallos: string[] = [];
    for (const h of todos.filter((b) => b.metodo)) {
      const directo = tienePuerta(h.texto) || CERRADO_SIN_ENTRADA_RE.test(h.texto);
      const porHelper = conPuerta.some((n) => new RegExp(`\\b${n}\\b`).test(h.texto.replace(/^[^=({]*/, '')));
      if (!directo && !porHelper) fallos.push(`${relPath} ${h.metodo}`);
    }
    if (REEXPORT_RE.test(content)) fallos.push(`${relPath} REEXPORT`);
    return fallos;
  }

  let sinPuerta: string[] = [];
  beforeAll(() => {
    sinPuerta = walkDir(API)
      // Sin el helper de exclusión: el tester r4 exige que nada después del
      // caso 21 lo llame. Los tests viven en __tests__ y no se llaman route.ts.
      .filter((f) => /route\.ts$/.test(f) && !f.split(path.sep).includes('__tests__') && !f.startsWith(INTEGRACIONES + path.sep))
      .flatMap((f) => {
        try {
          return sinPuertaEn(rel(f), stripAllComments(readFile(f)));
        } catch (err) {
          // Archivo transitorio de otra sesión: saltar, no caer.
          if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
          throw err;
        }
      });
  });

  test('cada handler tiene sesión, plataforma, cron, firma o está en la allow-list documentada', () => {
    const ofensores = sinPuerta.filter((k) => !SIN_PUERTA.has(k)).sort();
    if (ofensores.length > 0) console.error('handlers sin puerta del servidor:\n' + ofensores.join('\n'));
    expect(ofensores).toEqual([]);
  });

  test('la allow-list no tiene entradas viejas (ya con puerta o borradas)', () => {
    const viejas = [...SIN_PUERTA.keys()].filter((k) => !sinPuerta.includes(k)).sort();
    expect(viejas).toEqual([]);
  });

  test('el detector reconoce la sesión falsa (cliente sin cookies) y la puerta por helper local', () => {
    const falsa = [
      "export async function POST(request: Request) {",
      "  const supabaseAuth = createClient(url, anon);",
      "  const { data: { user } } = await supabaseAuth.auth.getUser();",
      "  return Response.json({ ok: !!user });",
      "}",
    ].join('\n');
    expect(sinPuertaEn('x/route.ts', falsa)).toEqual(['x/route.ts POST']);
    const porHelper = [
      "async function ctxDe(req: Request) {",
      "  return getServerOrgContext(req);",
      "}",
      "export async function GET(request: Request) {",
      "  const ctx = await ctxDe(request);",
      "  return Response.json(ctx.organizationId);",
      "}",
    ].join('\n');
    expect(sinPuertaEn('y/route.ts', porHelper)).toEqual([]);
    expect(sinPuertaEn('z/route.ts', "export { POST } from '../otra/route';")).toEqual(['z/route.ts REEXPORT']);
  });

  test('el middleware ya no excluye rutas borradas ni super-admin-cleanup, y los handlers borrados no vuelven', () => {
    const mw = readFile(path.join(SRC_ROOT, 'middleware.ts'));
    const skip = /function shouldSkipRoute[\s\S]*?const skipPatterns = \[([\s\S]*?)\];/.exec(stripAllComments(mw))?.[1] ?? '';
    for (const prefijo of ["'/api/test'", "'/api/sessions/'", "'/api/super-admin-cleanup'"]) {
      expect(skip).not.toContain(prefijo);
    }
    const matcher = /matcher:\s*\[[\s\S]*?'([^']+)'/.exec(mw)?.[1] ?? '';
    for (const token of ['api/test|', 'api/sessions|', 'api/super-admin-cleanup|']) expect(matcher).not.toContain(token);
    for (const muerta of [
      'stripe/transfer-payment-method',
      'sessions',
      'sessions/activity',
      'test-geolocation',
      'organization/members',
      'categorias/reglas',
      'domains/check-availability',
    ]) {
      expect(fs.existsSync(path.join(API, ...muerta.split('/'), 'route.ts'))).toBe(false);
    }
  });

  test('confirm-plan-change: organización de la sesión = metadata del Checkout, nunca del body; una sola implementación con el webhook', () => {
    const ruta = stripAllComments(readFile(path.join(API, 'stripe', 'confirm-plan-change', 'route.ts')));
    expect(ruta).toMatch(/getServerOrgContext\(\s*request\s*\)/);
    expect(ruta).toMatch(/exigirPermisoDeFacturacion\(/);
    expect(ruta).toMatch(/readOrgBody/);
    expect(ruta).toMatch(/organizacionDelCheckout\(\s*checkout\s*\)\s*;[\s\S]*!==\s*ctx\.organizationId/);
    expect(ruta).not.toMatch(/\|\|\s*(?:parseInt\()?\s*metadata/);
    expect(ruta).toMatch(/aplicarCheckoutDePlan\(/);
    const webhook = stripAllComments(readFile(path.join(API, 'stripe', 'webhook', 'route.ts')));
    expect(webhook).toMatch(/aplicarCheckoutDePlan\(/);
    expect(webhook).toMatch(/constructWebhookEvent\(/);
  });
});

// ===========================================================================
// 32. GO-sec 2026-09-28 — La clave de OpenExchangeRates es de servidor y el
//     catálogo GLOBAL de tasas (`currency_rates`) solo lo escribe la plataforma.
//
// La clave con prefijo público iba en el bundle del navegador y en el
// instalador del escritorio, y con ella el navegador escribía el catálogo que
// leen todas las organizaciones (RLS abierta a cualquier admin de cualquier
// organización). Migración 20260928150534_gosec_catalogo_tasas_solo_plataforma.
describe('32. Tasas de cambio: clave de servidor y catálogo solo de plataforma', () => {
  // Partida en dos para que este archivo no se delate a sí mismo.
  const PROHIBIDA = 'NEXT_PUBLIC_' + 'OPENEXCHANGERATES';
  const SERVIDOR = path.join(SRC_ROOT, 'lib', 'services', 'tasasCambio.server.ts');
  // Filtro propio, no el helper común: testerR4.f0sec.test.ts exige que desde el
  // caso 21 hasta el final de este archivo no se use ese helper.
  const esPrueba = (f: string) => /[\\/]__tests__[\\/]|\.test\.|\.spec\./.test(f);

  test('nadie usa la clave pública de OpenExchangeRates (src, escritorio, .env.example)', () => {
    const archivos = [
      ...walkDir(SRC_ROOT).filter((f) => !f.replace(/\\/g, '/').endsWith('__tests__/guardrails.test.ts')),
      path.join(REPO_ROOT, 'electron', 'scripts', 'build-web.js'),
      path.join(REPO_ROOT, '.env.example'),
    ];
    const conClave = archivos.filter((f) => fs.existsSync(f) && readFile(f).includes(PROHIBIDA)).map(rel);
    expect(conClave).toEqual([]);
    expect(readFile(path.join(REPO_ROOT, '.env.example'))).toMatch(/^OPENEXCHANGERATES_API_KEY=/m);
  });

  test('solo el módulo de servidor habla con openexchangerates.org, y no se puede cargar en el navegador', () => {
    const llaman = walkDir(SRC_ROOT)
      .filter((f) => !esPrueba(f))
      .filter((f) => /https:\/\/openexchangerates\.org/.test(readFile(f)))
      .map(rel);
    expect(llaman).toEqual(['lib/services/tasasCambio.server.ts']);
    const servidor = readFile(SERVIDOR);
    expect(servidor).toMatch(/process\.env\.OPENEXCHANGERATES_API_KEY/);
    expect(servidor).toMatch(/assertServerOnly\(\)/);
  });

  test('ningún archivo de cliente escribe currency_rates', () => {
    // `guardarTasasDeCambio` (openexchangerates.ts) recibe el cliente del
    // servidor: el cron y la ruta de plataforma le pasan service role. Con la
    // RLS cerrada, desde el navegador fallaría igual.
    const PERMITIDOS = new Set(['lib/services/openexchangerates.ts']);
    const escriben = walkDir(SRC_ROOT)
      .filter((f) => !esPrueba(f) && !/[\\/]app[\\/]api[\\/]/.test(f) && !/\.server\.ts$/.test(f))
      .filter((f) => /from\(\s*['"]currency_rates['"]\s*\)[\s\S]{0,200}?\.(insert|upsert|update|delete)\(/.test(stripAllComments(readFile(f))))
      .map(rel)
      .filter((r) => !PERMITIDOS.has(r));
    expect(escriben).toEqual([]);
  });

  test('el cron y la ruta manual escriben con service role detrás de su puerta', () => {
    const cron = stripAllComments(readFile(path.join(SRC_ROOT, 'app', 'api', 'cron', 'update-exchange-rates', 'route.ts')));
    expect(cron.match(/verifyCronSecret\(request\)/g)).toHaveLength(2);
    expect(cron.match(/actualizarTasasDeCambioGlobal\(getServiceClient\(\)\)/g)).toHaveLength(2);
    expect(cron).not.toMatch(/actualizarTasasDeCambioGlobal\(\s*\)/);
    const manual = stripAllComments(readFile(path.join(SRC_ROOT, 'app', 'api', 'finanzas', 'tasas-cambio', 'sincronizar', 'route.ts')));
    expect(manual).toMatch(/export const POST = withPlatformAdmin\(/);
    expect(manual).toMatch(/getServiceClient\(\)/);
    // Las pantallas piden la sincronización al servidor, no la hacen.
    for (const pantalla of ['ExchangeRatesTable.tsx', 'ExchangeRatesChart.tsx', 'ExchangeRateHistory.tsx']) {
      const src = readFile(path.join(SRC_ROOT, 'components', 'finanzas', 'monedas', pantalla));
      expect(src).toMatch(/sincronizarTasasDeCambio/);
      expect(src).not.toMatch(/actualizarTasasDeCambioGlobal|obtenerTasasDeCambio|llenarFechasFaltantesConDatosReales/);
    }
  });

  test('la migración quita las políticas de escritura y el EXECUTE de las funciones del catálogo', () => {
    const base = '20260928150534_gosec_catalogo_tasas_solo_plataforma';
    const sql = readFile(path.join(REPO_ROOT, 'supabase', 'migrations', `${base}.sql`));
    expect(fs.existsSync(path.join(REPO_ROOT, 'supabase', 'rollbacks', `${base}_rollback.sql`))).toBe(true);
    expect(sql).toMatch(/drop policy if exists currency_rates_insert_policy/);
    expect(sql).toMatch(/drop policy if exists currency_rates_update_policy/);
    expect(sql).toMatch(/revoke insert, update, delete, truncate on table public\.currency_rates from anon, authenticated/);
    expect(sql).toMatch(/revoke all on function %s from public, anon, authenticated/);
    for (const f of ['update_global_exchange_rates', 'insert_fallback_rates', 'fill_missing_currency_dates', 'save_global_exchange_rates', 'update_exchange_rates(integer)']) {
      expect(sql).toContain(f);
    }
  });
});

/**
 * 34. Invitaciones: el código no sale del servidor (GO-sec, auditoría de
 * acceso 2026-09-28, docs/design/AUTH-ACCESO-V2.md §4.1).
 *
 * `invitations.code` es la credencial que mete a quien la tenga en una
 * organización. `/auth/verify` la entregaba a quien solo conociera el correo
 * invitado; el navegador del admin la generaba con Math.random() y la leía de
 * la tabla; la clave anónima podía listarlas todas por RLS.
 *
 * Reglas:
 *  - Solo el servidor (`src/app/api/**`, `src/app/auth/verify/route.ts`,
 *    `src/lib/auth/invitaciones.ts`) consulta `invitations` pidiendo `code`,
 *    usa `*`, inserta, o llama `validate_invitation_by_code`.
 *  - En `/auth/verify` la invitación solo se busca con el correo que PROBÓ
 *    `verifyOtp` (`user.email`), nunca con el de la URL, y no hay consultas
 *    directas a `invitations`.
 *  - Ninguna respuesta de `/api/auth/invite*` devuelve el código ni `inviteUrl`.
 */
describe('34. Invitaciones: el código de invitación no sale del servidor', () => {
  const SERVIDOR = [
    /^app\/api\//,
    /^app\/auth\/verify\/route\.ts$/,
    /^lib\/auth\/invitaciones\.ts$/,
  ];
  const esServidor = (r: string) => SERVIDOR.some((re) => re.test(r));
  const CONSULTA_RE = /from\(\s*['"]invitations['"]\s*\)([\s\S]{0,400}?);/g;

  const archivos = walkDir(SRC_ROOT).filter((f) => !isExcluded(f));

  it('fuera del servidor nadie pide invitations.code, usa select(*) ni inserta invitaciones', () => {
    const infractores: string[] = [];
    for (const f of archivos) {
      const r = rel(f);
      if (esServidor(r)) continue;
      const contenido = stripAllComments(readFile(f));
      for (const m of contenido.matchAll(CONSULTA_RE)) {
        const cadena = m[1];
        const selects = [...cadena.matchAll(/\.select\(\s*(['"`])([\s\S]*?)\1/g)].map((s) => s[2]);
        const pideCodigo = selects.some((s) => s.split(',').some((c) => /^\s*(code|\*)\s*$/.test(c)));
        const inserta = /\.(insert|upsert)\(/.test(cadena);
        const sinColumnas = /\.select\(\s*\)/.test(cadena);
        if (pideCodigo || inserta || sinColumnas) infractores.push(r);
      }
      if (/validate_invitation_by_code/.test(contenido)) infractores.push(`${r} (validate_invitation_by_code)`);
    }
    expect(infractores).toEqual([]);
  });

  it('/auth/verify solo busca la invitación con el correo que probó verifyOtp', () => {
    const contenido = stripAllComments(readFile(path.join(SRC_ROOT, 'app', 'auth', 'verify', 'route.ts')));
    expect(contenido).not.toMatch(/from\(\s*['"]invitations['"]\s*\)\s*\.select/);
    const llamadas = [...contenido.matchAll(/codigoInvitacionDelCorreoVerificado\(([^)]*)\)/g)]
      .map((m) => m[1].trim())
      .filter((arg) => !arg.includes(':')); // la definición lleva tipos
    expect(llamadas.length).toBeGreaterThan(0);
    expect(llamadas.every((arg) => arg === 'user.email')).toBe(true);
    // El helper por correo solo vive dentro de la función de arriba.
    expect((contenido.match(/buscarInvitacionVigentePorCorreo\(/g) ?? []).length).toBe(1);
  });

  it('las respuestas de /api/auth/invite* no llevan el código ni inviteUrl', () => {
    const dir = path.join(SRC_ROOT, 'app', 'api', 'auth');
    const infractores: string[] = [];
    for (const f of walkDir(dir).filter((x) => !isExcluded(x))) {
      const contenido = stripAllComments(readFile(f));
      for (const m of contenido.matchAll(/NextResponse\.json\(\s*\{([\s\S]*?)\}\s*[,)]/g)) {
        // `code: err.code` (código de error) sí vale; `code: invitacion.code` no.
        if (/\binviteUrl\b|\bcode:\s*\w*(invit|fila|row|pending)\w*\.code\b|\binvite_code\b/i.test(m[1])) infractores.push(rel(f));
      }
    }
    expect(infractores).toEqual([]);
  });
});

/**
 * 33. Existencias: nada fuera del núcleo escribe stock_levels, stock_movements ni
 * stock_reservations (INVENTARIO-PLAN.md §3.2 y §5.1, bloque B0, 2026-09-28).
 *
 * Todo movimiento de stock pasa por la primitiva SQL `fn_inv_int_mover`
 * (bloqueo, una sola regla de costo promedio, lote, FEFO, seriales, kardex con
 * autor). Antes 15 funciones SQL y más de 10 servicios TS escribían estas
 * tablas con cuatro reglas de costo distintas y sin transacción.
 *
 * `PENDIENTES_POR_BLOQUE` es la deuda que queda al cerrar B0, cada archivo con el
 * bloque que lo pasa a una RPC. Solo puede ACHICARSE: un archivo nuevo que
 * escriba estas tablas rompe el primer test; uno de la lista que deje de
 * escribirlas rompe el segundo (quítalo de la lista en el mismo commit). B10
 * cierra la RLS en solo lectura cuando la lista quede vacía.
 */
describe('33. Existencias: nada fuera del núcleo escribe las tablas de stock', () => {
  const ESCRITURA_STOCK_RE = /from\(\s*['"](stock_levels|stock_movements|stock_reservations)['"]\s*\)[\s\S]{0,300}?\.(insert|upsert|update|delete)\(/;
  // Filtro propio (ver el caso 32): sin el helper común.
  const esPrueba33 = (f: string) => /[\\/]__tests__[\\/]|\.test\.|\.spec\./.test(f);
  const PENDIENTES_POR_BLOQUE: Record<string, string> = {
    'lib/ai/assistant/undoService.ts': 'B9 · deshacer por fn_producto_int_ajustar_stock',
    'lib/services/aiActionsService.ts': 'B9 · actualizar stock por fn_producto_int_ajustar_stock',
  };
  const escritores = () =>
    walkDir(SRC_ROOT)
      .filter((f) => !esPrueba33(f))
      .filter((f) => ESCRITURA_STOCK_RE.test(stripAllComments(readFile(f))))
      .map(rel)
      .sort();

  test('ningún archivo nuevo escribe stock_levels / stock_movements / stock_reservations', () => {
    const nuevos = escritores().filter((r) => !(r in PENDIENTES_POR_BLOQUE));
    // Si esto falla: llama a una RPC que pase por fn_inv_int_mover (ver
    // src/lib/inventario/nucleo/tipos.ts); no escribas las tablas desde src/.
    expect(nuevos).toEqual([]);
  });

  test('la deuda solo se achica: cada pendiente sigue escribiendo (si no, quítalo de la lista)', () => {
    const actuales = new Set(escritores());
    const yaResueltos = Object.keys(PENDIENTES_POR_BLOQUE).filter((r) => !actuales.has(r));
    expect(yaResueltos).toEqual([]);
  });

  test('stockMovementService es una fachada de RPC: no toca las tablas', () => {
    const src = stripAllComments(readFile(path.join(SRC_ROOT, 'lib', 'services', 'stockMovementService.ts')));
    expect(src).not.toMatch(/\.from\(/);
    for (const rpc of ['decrement_stock_with_recipe', 'fn_stock_reservar', 'fn_stock_liberar_reserva', 'fn_kardex_entrada_compra', 'fn_inv_reversion_entrada']) {
      expect(src).toContain(`'${rpc}'`);
    }
  });

  test('B8: la recepción de una OC solo va por fn_oc_recepcionar (sin copia en TS)', () => {
    // Antes purchaseOrderService.receiveItems/receiveItemsWithSerials calculaban en
    // el navegador lo recibido, escribían received_quantity línea por línea, el
    // stock en otra llamada que «no bloqueaba la recepción» y los seriales uno a
    // uno con los errores en la consola. Hoy todo es una RPC transaccional.
    const oc = stripAllComments(readFile(path.join(SRC_ROOT, 'lib', 'services', 'purchaseOrderService.ts')));
    expect(oc).not.toMatch(/incrementOnPurchase|serialTrackingService|receiveItems(WithSerials)?\s*\(/);
    expect(oc).not.toMatch(/from\(\s*['"]purchase_order_items['"]\s*\)[\s\S]{0,200}?\.update\(\s*\{[\s\S]{0,80}received_quantity/);
    const fachada = stripAllComments(readFile(path.join(SRC_ROOT, 'lib', 'services', 'stockMovementService.ts')));
    expect(fachada).toMatch(/ORIGENES_COMPRA = new Set\(\['purchase', 'purchase_invoice'\]\)/);
    const llamanConOC = walkDir(SRC_ROOT)
      .filter((f) => !esPrueba33(f))
      .filter((f) => /incrementOnPurchase\([\s\S]{0,400}?['"]purchase_order['"]/.test(stripAllComments(readFile(f))))
      .map(rel);
    expect(llamanConOC).toEqual([]);
    const ruta = readFile(path.join(SRC_ROOT, 'app', 'api', 'inventario', 'ordenes-compra', '[id]', 'recepcionar', 'route.ts'));
    expect(ruta).toMatch(/withOrg\(/);
    expect(ruta).toMatch(/'fn_oc_recepcionar'/);
    expect(ruta).toMatch(/p_org:\s*ctx\.organizationId/);
  });

  test('nadie llama a la primitiva ni a sus internas desde src/', () => {
    const llaman = walkDir(SRC_ROOT)
      .filter((f) => !esPrueba33(f))
      .filter((f) => /rpc\(\s*['"]fn_inv_int_/.test(readFile(f)))
      .map(rel);
    expect(llaman).toEqual([]);
  });
});

// ── Búsqueda única de clientes (2026-09-29) ─────────────────────────────────
// Cada pantalla buscaba clientes con su propio `.or(full_name.ilike.%${texto}%…)`:
// sin tildes, frase completa, 20 primeros por orden alfabético y una coma o un
// paréntesis rompían el filtro (la lista salía vacía). Ahora todas pasan por
// `buscarClientes` (RPC fn_clientes_buscar) y el POS sin red por el espejo
// `buscarClientesEnLista` (src/lib/clientes/busqueda.ts).
describe('Búsqueda única de clientes', () => {
  const esPruebaCli = (f: string) => /[\\/]__tests__[\\/]|\.test\.tsx?$/.test(f);

  test('ningún archivo interpola texto en un .or() sobre columnas de clientes', () => {
    const RE = /\.or\(\s*`[^`]*\b(full_name|first_name|last_name|identification_number|doc_number|company_name|trade_name)\.ilike[^`]*\$\{/;
    const ofensores = walkDir(SRC_ROOT)
      .filter((f) => !esPruebaCli(f))
      .filter((f) => RE.test(stripAllComments(readFile(f))))
      .map(rel);
    expect(ofensores).toEqual([]);
  });

  test('la RPC fn_clientes_buscar solo se llama desde el servicio único', () => {
    const llaman = walkDir(SRC_ROOT)
      .filter((f) => !esPruebaCli(f))
      .filter((f) => /rpc\(\s*['"]fn_clientes_buscar['"]/.test(readFile(f)))
      .map(rel);
    expect(llaman).toEqual(['lib/services/customers/busquedaClientesService.ts']);
  });

  test('el POS (en línea y sin red) usa la búsqueda única', () => {
    const pos = stripAllComments(readFile(path.join(SRC_ROOT, 'lib', 'services', 'posService.ts')));
    expect(pos).toMatch(/buscarClientes\(supabase,/);
    expect(pos).not.toMatch(/from\(\s*['"]customers['"]\s*\)[\s\S]{0,300}?\.or\(/);
    const offline = stripAllComments(readFile(path.join(SRC_ROOT, 'lib', 'offline', 'posOfflineReads.ts')));
    expect(offline).toMatch(/buscarClientesEnLista\(/);
  });
});

// Acceso v3, fase 5 (docs/design/AUTH-ACCESO-V2.md §13.4 y §13.5): el rol, la
// organización, el cargo y el estado de OTROS miembros solo cambian por las RPC
// fn_miembro_* (lib/services/miembrosService.ts). Escribirlos desde el
// navegador no hace nada (RLS lo filtra en silencio) y, sobre la propia fila,
// el disparador lo rechaza. Único cambio directo permitido: salir uno mismo
// (is_active = false en ManageOrganizationsTab).
describe('35. Miembros: rol, cargo, estado y retiro solo por las RPC fn_miembro_*', () => {
  const esPrueba = (f: string) => /[\\/]__tests__[\\/]|\.test\.tsx?$/.test(f);
  const DE_NAVEGADOR = /from\s+['"]@\/lib\/supabase\/config['"]/;
  const ESCRITURA = /from\(\s*['"]organization_members['"]\s*\)\s*\.(?:update\(\s*\{[^}]*\b(?:role_id|is_super_admin|organization_id|job_position_id|user_id)\b|delete\()/;

  test('ningún archivo con el cliente del navegador escribe rol, cargo u organización de un miembro, ni lo borra', () => {
    const ofensores = walkDir(SRC_ROOT)
      .filter((f) => !esPrueba(f))
      .filter((f) => {
        const s = stripAllComments(readFile(f));
        return DE_NAVEGADOR.test(s) && ESCRITURA.test(s);
      })
      .map(rel);
    expect(ofensores).toEqual([]);
  });

  test('las RPC de gestión de miembros solo se llaman desde el servicio único', () => {
    const llaman = walkDir(SRC_ROOT)
      .filter((f) => !esPrueba(f))
      .filter((f) => /rpc\(\s*fn\b|rpc\(\s*['"]fn_miembro_/.test(readFile(f)) && /fn_miembro_/.test(readFile(f)))
      .map(rel);
    // Excepción documentada: Roles y permisos › «¿Qué puede hacer?» guarda el alcance por
    // sucursal en el SERVIDOR (withOrg, cliente de la sesión) con la misma RPC que Miembros,
    // `fn_miembro_asignar_sucursales`, en vez de una segunda función con otra semántica
    // (fn_alcance_sucursal_guardar trataba la lista vacía como «todas»). miembrosService usa el
    // cliente del navegador y no sirve en un route handler. Solo esa RPC.
    expect(llaman).toEqual(['lib/services/miembrosService.ts', 'lib/services/roles/rolesServidor.server.ts']);
    const rpcsRoles = readFile(path.join(SRC_ROOT, 'lib/services/roles/rolesServidor.server.ts')).match(/fn_miembro_\w+/g) ?? [];
    expect([...new Set(rpcsRoles)]).toEqual(['fn_miembro_asignar_sucursales']);
  });
});

// CRM ola 1 (docs/crm/PLAN-FIGMA-A-CODIGO.md §7.4.7, decisiones D2 y D5).
//
// 36a. Las oportunidades y las actividades se escriben POR EL SERVIDOR: rutas
// `/api/crm/opportunities/**` (RPC `crm_create/update/delete_opportunity`,
// `opportunityStageService`) y `/api/crm/activities/**`, con la organización de
// la sesión y los permisos `crm.*`. Desde el navegador (`src/components/crm/**`)
// no hay transacción, ni permiso, ni autoría. La allow-list es la DEUDA que
// existía al abrir la ola 1 (2026-09-29): se congeló aquí y la ola 3B la vació
// (pipeline, drawer, oportunidades, equipo y el código muerto `ImportLeadsCsv`).
// Solo queda la fusión de identidades. Prohibido añadir entradas; quitar las
// que se migren.
//
// 36b. D2 (dueño, 2026-09-29): un lead ES un cliente con lifecycle_stage='lead'.
// No se crean oportunidades `record_type='lead'` nuevas: ni desde TypeScript
// (`record_type: 'lead'` en un objeto que se escribe) ni desde una migración
// posterior a 20260930160800 (que retiró el último escritor, `web_capture_lead`).
describe('36. CRM ola 1: escrituras de oportunidades/actividades por el servidor y sin leads-oportunidad nuevos', () => {
  const esPrueba = (f: string) => /[\\/]__tests__[\\/]|\.test\.tsx?$/.test(f);
  const ESCRITURA = /from\(\s*['"](opportunities|activities)['"]\s*\)\s*\.(insert|update|delete|upsert)\(/;
  const CRM_COMPONENTES = path.join(SRC_ROOT, 'components', 'crm');
  const DEUDA_NAVEGADOR = new Map<string, string>([
    // `components/crm/actividades/ActividadesService.ts` salió en la ola 3A: edita y borra por PATCH/DELETE /api/crm/activities/[id].
    // Ola 3B (2026-09-30) vació la deuda del pipeline, el drawer, Oportunidades y Equipo:
    //  - `oportunidades/opportunitiesService.ts` → POST, PATCH (+ …/stage y …/seguimiento) y DELETE /api/crm/opportunities/**;
    //  - `pipeline/TableView.tsx` → DELETE /api/crm/opportunities/[id];
    //  - `pipeline/drawer/SalesTeamTerritorySelectors.tsx` y `equipo/tabs/AsignarTab.tsx` → PATCH /api/crm/opportunities/[id];
    //  - `oportunidades/ScoringSection.tsx` → PUT /api/crm/opportunities/[id]/score (cálculo en el servidor);
    //  - `pipeline/services/pipelineService.ts` → POST /api/crm/opportunities;
    //  - `oportunidades/ImportLeadsCsv.tsx` era código muerto (sin importadores): se borró.
    // La última entrada (fusión de identidades) se cerró el 2026-10-06: la fusión
    // es la RPC transaccional `crm_merge_customers` vía POST /api/crm/customer-merges.
  ]);

  const ofensoresNavegador = (): string[] =>
    walkDir(CRM_COMPONENTES)
      .filter((f) => !esPrueba(f) && /\.(ts|tsx)$/.test(f))
      .filter((f) => ESCRITURA.test(stripAllComments(readFile(f))))
      .map(rel)
      .sort();

  test('ningún archivo nuevo de src/components/crm/** escribe opportunities o activities con el cliente del navegador', () => {
    const nuevos = ofensoresNavegador().filter((f) => !DEUDA_NAVEGADOR.has(f));
    if (nuevos.length > 0) console.error('Escriben opportunities/activities desde el navegador (usar /api/crm/**):\n' + nuevos.join('\n'));
    expect(nuevos).toEqual([]);
  });

  test('la deuda congelada no tiene entradas obsoletas', () => {
    const actuales = new Set(ofensoresNavegador());
    const obsoletas = Array.from(DEUDA_NAVEGADOR.keys()).filter((f) => !actuales.has(f));
    expect(obsoletas).toEqual([]);
  });

  test('ningún archivo de src/ escribe una oportunidad con record_type = "lead" (D2)', () => {
    const ofensores = walkDir(SRC_ROOT)
      .filter((f) => !esPrueba(f) && /\.(ts|tsx)$/.test(f))
      .filter((f) => /\brecord_type\s*:\s*['"]lead['"]/.test(stripAllComments(readFile(f))))
      .map(rel);
    expect(ofensores).toEqual([]);
  });

  test('ninguna migración posterior a la ola 1 inserta oportunidades record_type = "lead" (D2)', () => {
    const dir = path.join(REPO_ROOT, 'supabase', 'migrations');
    const ofensoras = fs
      .readdirSync(dir)
      .filter((f) => /^\d{14}_.*\.sql$/.test(f) && f.slice(0, 14) >= '20260930160800')
      .filter((f) => {
        const sql = readFile(path.join(dir, f)).replace(/--[^\n]*/g, '');
        const inserts = sql.match(/insert\s+into\s+(?:public\.)?opportunities\b[\s\S]*?;/gi) ?? [];
        return inserts.some((i) => /'lead'/.test(i));
      });
    expect(ofensoras).toEqual([]);
  });

  // Ola 3B (plan §7.4.7): las pantallas nuevas de Pipeline, Oportunidades,
  // drawer, detalle, formulario y diálogos leen y escriben SOLO por
  // `/api/crm/**`. Única excepción: `pasosGanar.ts` arma las dependencias de los
  // ejecutores únicos de `wonCloseSteps` (los mismos del `WonCloseModal`).
  test('las pantallas de la ola 3B no importan el cliente de Supabase del navegador', () => {
    const dirs = ['oportunidad', 'pipeline/pantalla', 'oportunidades/pantalla'].map((d) => path.join(CRM_COMPONENTES, d));
    const ofensores = dirs
      .flatMap((d) => walkDir(d))
      .filter((f) => !esPrueba(f) && /\.(ts|tsx)$/.test(f) && !f.endsWith('pasosGanar.ts'))
      .filter((f) => /@\/lib\/supabase\/config/.test(stripAllComments(readFile(f))))
      .map(rel);
    expect(ofensores).toEqual([]);
  });

  test('crm_create_opportunity fija record_type = deal (no lo lee del cuerpo)', () => {
    const sql = readFile(path.join(REPO_ROOT, 'supabase', 'migrations', '20260930160600_crm_ola1_oportunidad_rpc.sql'));
    const alta = sql.slice(sql.indexOf('create or replace function public.crm_create_opportunity'), sql.indexOf('create or replace function public.crm_update_opportunity'));
    expect(alta).toMatch(/'open',\s*'deal'/);
    expect(alta).not.toMatch(/v_data\s*->>\s*'record_type'/);
  });
});

/**
 * 38. get_user_permission_codes: cada quien lee solo sus propios permisos
 * (tanda 3, 2026-09-30, docs/design/SHELL-FIGMA-A-CODIGO.md).
 *
 * La RPC es SECURITY DEFINER y aceptaba cualquier `p_user_id`. Desde
 * `20260930220000_permisos_codigos_solo_propios` la base solo deja pedir los de
 * otra persona a un admin de la organización (super admin / rol 1-2 por id) o a
 * quien tenga `users.view`. Todos los llamadores de src/ piden los del usuario
 * de la sesión: si alguno empieza a pasar otro id, la base lo rechaza con 42501
 * y esta prueba avisa antes.
 */
describe('38. get_user_permission_codes: solo los permisos propios', () => {
  /**
   * Única excepción (2026-10-06, Roles y permisos › «¿Qué puede hacer esta
   * persona?», Figma «13. Equipo › Roles y permisos»): la hoja calcula los
   * permisos efectivos de OTRA persona con la misma función de la base, en vez
   * de reimplementar la precedencia rol/cargo (regla 7). Es justo el caso que
   * la migración 20260930220000 admite —admin o `users.view`— y el servicio lo
   * exige antes (`capacidades.verPersonas`, comprobado abajo); la base lo
   * vuelve a exigir y responde 42501 si no.
   */
  const EXCEPCIONES_OTRA_PERSONA: Record<string, string> = {
    'lib/services/roles/rolesServidor.server.ts': 'objetivo.user_id',
  };

  test('todo llamador de src/ pasa el usuario de la sesión como p_user_id', () => {
    const permitidos = new Set(['ctx.userId', 'userId']);
    const ofensores: string[] = [];
    let total = 0;
    for (const f of walkDir(SRC_ROOT)) {
      if (/__tests__|\.test\.tsx?$/.test(f)) continue;
      const src = readFile(f);
      const llamadas = src.match(/rpc\(\s*'get_user_permission_codes'\s*,\s*\{[^}]*\}/g) ?? [];
      for (const l of llamadas) {
        total += 1;
        const m = l.match(/p_user_id\s*:\s*([\w.]+)/);
        const excepcion = EXCEPCIONES_OTRA_PERSONA[rel(f)];
        if (m && excepcion === m[1]) continue;
        if (!m || !permitidos.has(m[1])) ofensores.push(`${rel(f)}: ${l.replace(/\s+/g, ' ')}`);
      }
    }
    expect(ofensores).toEqual([]);
    // Si el regex dejara de encontrar llamadas, la prueba no protegería nada.
    expect(total).toBeGreaterThanOrEqual(7);
  });

  test('la excepción de «¿Qué puede hacer?» exige users.view (o admin) antes de pedir los permisos de otra persona', () => {
    const src = readFile(path.join(SRC_ROOT, 'lib', 'services', 'roles', 'rolesServidor.server.ts'));
    const cuerpo = src.slice(src.indexOf('export async function quePuedeHacer'), src.indexOf('export async function guardarAlcance'));
    expect(cuerpo).toMatch(/if \(!capacidades\.verPersonas && !esPropio\) throw new ErrorRoles\(403/);
    expect(cuerpo.indexOf('capacidades.verPersonas')).toBeLessThan(cuerpo.indexOf("'get_user_permission_codes'"));
    expect(src).toMatch(/verPersonas: 'users\.view'/);
  });

  test('la migración restringe a los propios, fija search_path y revoca a anon', () => {
    const base = '20260930220000_permisos_codigos_solo_propios';
    const sql = readFile(path.join(REPO_ROOT, 'supabase', 'migrations', `${base}.sql`));
    expect(fs.existsSync(path.join(REPO_ROOT, 'supabase', 'rollbacks', `${base}_rollback.sql`))).toBe(true);
    expect(sql).toMatch(/p_user_id IS DISTINCT FROM v_uid/);
    expect(sql).toMatch(/fn_assert_acceso_org\(p_organization_id\)/);
    expect(sql).toMatch(/check_user_permission\(v_uid, p_organization_id, 'users\.view'\)/);
    expect(sql).toMatch(/set search_path to 'public', 'pg_temp'/);
    expect(sql).toMatch(/revoke execute on function public\.get_user_permission_codes\(uuid, integer\) from public, anon/);
  });
});

/**
 * 39. Variantes de un padre eliminado (docs/inventario/VARIANTES-HUERFANAS.md).
 *
 * El 2026-09-30 había 2.084 variantes vivas bajo 398 padres eliminados: eliminar
 * un padre no tocaba sus variantes y el stock y el inicio las contaban (la org 137
 * veía «226 agotados» y la lista de Productos, 0). Desde 20260930233000 la baja
 * cae en cascada por un disparador sobre products.status, y desde 20260930233100
 * las lecturas de inventario/POS/reportes llevan el predicado `pp_elim`.
 *
 * - Nadie en src/ elimina productos por las RPC legadas ni con un UPDATE directo:
 *   el camino es fn_producto_cambiar_estado / fn_productos_estado_masivo /
 *   fn_producto_variante_estado (permiso en el servidor; el disparador hace el resto).
 * - Toda función nueva que lea stock_levels junto con products lleva `pp_elim`
 *   (o entra en la allow-list con su motivo).
 *
 * fn_avisos_miembro_stock y fn_avisos_miembro_stock_cero sí excluyen la
 * variante de un padre eliminado, pero el predicado no usa el alias pp_elim:
 * el padre tiene que existir y su status no puede ser deleted (alias padre).
 * El SQL ya está aplicado y el archivo tiene que coincidir con
 * schema_migrations, así que no se reescribe para cambiar el alias.
 */
describe('39. Variantes de un padre eliminado: baja en cascada y lecturas sin huérfanas', () => {
  const DIR = path.join(REPO_ROOT, 'supabase', 'migrations');
  const DESDE = '20260930233100';
  /** Motivo por el que el detector no exige el alias pp_elim. */
  const PERMITIDAS: Record<string, string> = {
    fn_avisos_miembro_stock:
      'Excluye la variante de un padre eliminado con alias padre (status distinto de deleted) en 20261001211901. El detector solo reconoce pp_elim.',
    fn_avisos_miembro_stock_cero:
      'La misma exclusión, con alias padre, en 20261001211941. El detector solo reconoce pp_elim.',
    decrement_stock_with_recipe:
      'No consulta stock_levels. El detector extiende el cuerpo hasta el final de 20261023102907 y ahí entra el backfill, que nombra stock_levels y products. La función solo descuenta por la primitiva.',
    fn_auto_journal_stock_movement:
      'No lista existencias. Toma el costo promedio y el nombre del product_id del movimiento que ya ocurrió, para armar el asiento. Excluir la variante de un padre eliminado dejaría ese movimiento sin contabilizar.',
    fn_importar_productos_lote:
      'No lista existencias: es el upsert de la importación por SKU. Busca el producto o el padre por SKU (y reactiva el eliminado que se vuelve a importar) y escribe stock_levels del producto de la fila. Filtrar por pp_elim haría que la fila no encuentre su propio producto. 20261027213000 solo agrega el permiso para crear categorías.',
    fn_bloquear_stock_padre_variantes:
      'Trigger de 20261027214000 sobre stock_levels: no lista existencias, solo bloquea entradas al padre si tiene variantes con status distinto de deleted (exclusión ya presente con alias v).',
  };

  function definicionesDeStock(sql: string): Array<{ nombre: string; conPredicado: boolean }> {
    const limpio = sql.replace(/--.*$/gm, '');
    const re = /create\s+or\s+replace\s+function\s+public\.(\w+)\s*\(/gi;
    const inicios = [...limpio.matchAll(re)].map((m) => ({ nombre: m[1], i: m.index ?? 0 }));
    return inicios
      .map((f, k) => ({ nombre: f.nombre, cuerpo: limpio.slice(f.i, inicios[k + 1]?.i ?? undefined) }))
      .filter((f) => /\bstock_levels\b/.test(f.cuerpo) && /\bproducts\b/.test(f.cuerpo))
      .map((f) => ({ nombre: f.nombre, conPredicado: /\bpp_elim\b/.test(f.cuerpo) }));
  }

  function funcionesSinPredicado(sql: string): string[] {
    return definicionesDeStock(sql).filter((f) => !f.conPredicado).map((f) => f.nombre);
  }

  test('las tres migraciones existen con su rollback', () => {
    for (const m of [
      '20260930233000_inv_variantes_baja_en_cascada',
      '20260930233100_inv_variantes_huerfanas_lecturas',
      '20260930233200_inv_variantes_huerfanas_limpieza',
    ]) {
      expect(fs.existsSync(path.join(DIR, `${m}.sql`))).toBe(true);
      expect(fs.existsSync(path.join(REPO_ROOT, 'supabase', 'rollbacks', `${m}_rollback.sql`))).toBe(true);
    }
  });

  test('el detector reconoce una lectura de stock sin el predicado y acepta la que lo lleva', () => {
    const sin = "create or replace function public.x(p integer) returns int as $$ select count(*) from stock_levels sl join products p on p.id = sl.product_id $$;";
    const con = sin.replace('$$;', '') + " where not exists (select 1 from public.products pp_elim where pp_elim.id = p.parent_product_id and pp_elim.status = 'deleted') $$;";
    expect(funcionesSinPredicado(sin)).toEqual(['x']);
    expect(funcionesSinPredicado(con)).toEqual([]);
  });

  test('ninguna función nueva que lea stock y productos olvida excluir variantes de un padre eliminado', () => {
    // Cuenta la ÚLTIMA definición de cada función (la vigente en la base): un
    // `.sql` ya aplicado no se puede reescribir (debe coincidir con
    // schema_migrations), así que una función que nació sin el predicado se
    // corrige con una migración posterior que la reemplaza. Caso real:
    // fn_reporte_stock_critico_detalle, 20261005121435 → 20261005122924.
    const vigente = new Map<string, { archivo: string; conPredicado: boolean }>();
    for (const f of fs.readdirSync(DIR).filter((n) => n.endsWith('.sql') && n.slice(0, 14) > DESDE).sort()) {
      for (const d of definicionesDeStock(readFile(path.join(DIR, f)))) vigente.set(d.nombre, { archivo: f, conPredicado: d.conPredicado });
    }
    const ofensores = [...vigente]
      .filter(([nombre, d]) => !d.conPredicado && !PERMITIDAS[nombre])
      .map(([nombre, d]) => `${d.archivo}: ${nombre}`);
    expect(ofensores).toEqual([]);
  });

  test('el aviso de stock excluye la variante de un padre eliminado', () => {
    for (const archivo of ['20261001211901_avisos_miembro_stock.sql', '20261001211941_avisos_miembro_resumenes.sql']) {
      const sql = readFile(path.join(DIR, archivo));
      expect(sql).toMatch(/parent_product_id = p\.id/);
      expect(sql).toMatch(/padre\.id = p\.parent_product_id/);
      expect(sql).toMatch(/padre\.status/);
      expect(sql).toMatch(/<> 'deleted'/);
    }
  });

  test('src/ no elimina productos por las RPC legadas ni con un UPDATE directo', () => {
    const ofensores: string[] = [];
    for (const f of walkDir(SRC_ROOT)) {
      if (/__tests__|\.test\.tsx?$/.test(f)) continue;
      const src = stripAllComments(readFile(f));
      if (/rpc\(\s*['"](soft_delete_product|deactivate_product)['"]/.test(src)) ofensores.push(`${rel(f)}: RPC legada`);
      if (/\.from\(\s*['"]products['"]\s*\)[\s\S]{0,300}?\.update\(\s*\{[^}]*status\s*:\s*['"]deleted['"]/.test(src)) {
        ofensores.push(`${rel(f)}: UPDATE directo a deleted`);
      }
    }
    expect(ofensores).toEqual([]);
  });
});

/**
 * 40. Una línea NUEVA de venta no lleva un producto eliminado
 *     (docs/inventario/VARIANTES-HUERFANAS.md, «RPC legadas y POS»).
 *
 * Desde 20260930234100 el punto único es fn_producto_exigir_vendible (producto o
 * padre con status 'deleted' → producto_eliminado, salvo línea anterior a la baja).
 * Lo llaman fn_pos_validar_linea_venta (pos_checkout_v1: mostrador, crédito, sin
 * conexión y mesas), el alta de fn_factura_venta_guardar y las dos RPC de GO
 * Assistant. Toda función nueva que inserte en sale_items debe pasar por él (o por
 * el validador del POS), o entrar en la allow-list con su motivo.
 */
describe('40. Ventas: ninguna función nueva inserta líneas sin comprobar que el producto no está eliminado', () => {
  const DIR = path.join(REPO_ROOT, 'supabase', 'migrations');
  const DESDE = '20260930234100';
  /** Funciones que insertan sale_items sin la comprobación, con motivo. */
  const PERMITIDAS: Record<string, string> = {};

  function funcionesSinComprobar(sql: string): string[] {
    const limpio = sql.replace(/--.*$/gm, '');
    const re = /create\s+or\s+replace\s+function\s+public\.(\w+)\s*\(/gi;
    const inicios = [...limpio.matchAll(re)].map((m) => ({ nombre: m[1], i: m.index ?? 0 }));
    return inicios
      .map((f, k) => ({ nombre: f.nombre, cuerpo: limpio.slice(f.i, inicios[k + 1]?.i ?? undefined) }))
      .filter((f) => /insert\s+into\s+(public\.)?sale_items\b/i.test(f.cuerpo))
      .filter((f) => !/\b(fn_producto_exigir_vendible|fn_pos_validar_linea_venta)\b/.test(f.cuerpo))
      .map((f) => f.nombre);
  }

  test('las dos migraciones existen con su rollback', () => {
    for (const m of ['20260930234000_inv_rpc_legadas_baja_producto_permiso', '20260930234100_pos_rechaza_producto_eliminado']) {
      expect(fs.existsSync(path.join(DIR, `${m}.sql`))).toBe(true);
      expect(fs.existsSync(path.join(REPO_ROOT, 'supabase', 'rollbacks', `${m}_rollback.sql`))).toBe(true);
    }
  });

  test('el detector reconoce un insert en sale_items sin la comprobación y acepta el que la lleva', () => {
    const sin = 'create or replace function public.x(p integer) returns void as $$ begin insert into public.sale_items (sale_id) values (null); end $$;';
    const con = sin.replace('begin', 'begin perform public.fn_producto_exigir_vendible(1, 2, now());');
    expect(funcionesSinComprobar(sin)).toEqual(['x']);
    expect(funcionesSinComprobar(con)).toEqual([]);
  });

  /** Funciones (de cualquier tipo) que una migración define o redefine. */
  function funcionesDefinidas(sql: string): string[] {
    const limpio = sql.replace(/--.*$/gm, '');
    return [...limpio.matchAll(/create\s+or\s+replace\s+function\s+public\.(\w+)\s*\(/gi)].map((m) => m[1]);
  }

  // Cuenta la ÚLTIMA definición de cada función, que es la que queda en la base: una
  // migración aplicada no se reescribe (POLITICA-MIGRACIONES), se corrige con otra que la
  // redefina. Así ocurrió con fn_confirmar_pedido_web_completo (20261006124814) y
  // pos_mesa_agregar_pedido_web (20261006125104), corregidas en 20261006130415. Una
  // redefinición posterior SIN la comprobación vuelve a fallar aquí.
  test('ninguna migración nueva inserta sale_items sin fn_producto_exigir_vendible', () => {
    const ultima = new Map<string, { archivo: string; sinComprobar: boolean }>();
    for (const f of fs.readdirSync(DIR).filter((n) => n.endsWith('.sql') && n.slice(0, 14) >= DESDE).sort()) {
      const sql = readFile(path.join(DIR, f));
      const sin = new Set(funcionesSinComprobar(sql));
      for (const nombre of funcionesDefinidas(sql)) ultima.set(nombre, { archivo: f, sinComprobar: sin.has(nombre) });
    }
    const ofensores = [...ultima.entries()]
      .filter(([nombre, u]) => u.sinComprobar && !PERMITIDAS[nombre])
      .map(([nombre, u]) => `${u.archivo}: ${nombre}`)
      .sort();
    expect(ofensores).toEqual([]);
  });

  test('una redefinición posterior sin la comprobación vuelve a contar como ofensora', () => {
    const con = 'create or replace function public.x(p integer) returns void as $$ begin perform public.fn_producto_exigir_vendible(1, 2, now()); insert into public.sale_items (sale_id) values (null); end $$;';
    const sin = 'create or replace function public.x(p integer) returns void as $$ begin insert into public.sale_items (sale_id) values (null); end $$;';
    expect(funcionesDefinidas(sin)).toEqual(['x']);
    expect(funcionesSinComprobar(con)).toEqual([]);
    expect(funcionesSinComprobar(sin)).toEqual(['x']);
  });

  test('el código de error llega traducido al POS', () => {
    const src = readFile(path.join(REPO_ROOT, 'src', 'lib', 'pos', 'erroresCobro.ts'));
    expect(src).toContain("'producto_eliminado'");
  });
});

/**
 * 41. RPC assistant_* del GO Asistente: ni anon, ni organización ni usuario del llamador
 *     (docs/ia-chat/GO-ASISTENTE-FIGMA-A-CODIGO.md, «Endurecimiento de las RPC
 *     assistant_* (2026-09-30)»).
 *
 * Desde 20260930235000 toda assistant_* empieza por public.fn_assistant_exigir(org,
 * usuario, códigos): con sesión exige p_user_id = auth.uid(), pertenencia y permiso
 * (admin o alguno de los códigos); sin sesión, solo service_role. EXECUTE revocado a
 * public y anon. Lo que este bloque impide:
 *   - una assistant_* nueva (o redefinida) sin la guarda o sin su revoke de anon;
 *   - un GRANT a anon sobre una assistant_*;
 *   - que la herramienta del asistente admita un permiso que la base rechaza (el
 *     asistente ofrecería la acción y fallaría al confirmarla);
 *   - que src/ llame a una assistant_* que no pasó por la guarda.
 */
describe('41. GO Asistente: toda RPC assistant_* lleva fn_assistant_exigir y no es ejecutable por anon', () => {
  const DIR = path.join(REPO_ROOT, 'supabase', 'migrations');
  const DESDE = '20260930235000';
  const MIGRACION = '20260930235000_assistant_rpc_endurecimiento';

  /** Qué RPC alcanza cada herramienta (directa, anidada o al deshacer). */
  const RPC_POR_HERRAMIENTA: Record<string, string[]> = {
    registrar_venta: ['assistant_register_sale'],
    crear_ajuste_inventario: ['assistant_create_adjustment'],
    crear_orden_compra: ['assistant_create_purchase_order'],
    crear_traslado: ['assistant_create_transfer'],
    cargar_productos_masivo: ['assistant_bulk_load_products', 'assistant_create_product', 'assistant_set_product_price', 'assistant_create_adjustment'],
    registrar_factura_compra: ['assistant_register_purchase_invoice', 'assistant_void_purchase_invoice'],
    registrar_factura_venta: ['assistant_register_sales_invoice', 'assistant_void_sales_invoice'],
    create_product: ['assistant_create_product'],
    update_product_price: ['assistant_set_product_price'],
  };

  /**
   * Códigos exigidos por la guarda de cada assistant_*, tal como los deja la última
   * migración que la toca. Reconoce el parche sobre la definición viva (bloque
   * `v_oid … v_new`) y la definición completa (`create or replace function`).
   */
  function codigosDeLaGuarda(sql: string): Record<string, string[] | null> {
    const limpio = sql.replace(/^\s*--.*$/gm, '');
    const inicio = /(?:v_oid\s+oid\s*:=\s*'public\.|create\s+or\s+replace\s+function\s+public\.)(assistant_\w+)\s*\(/gi;
    const marcas = [...limpio.matchAll(inicio)].map((m) => ({ nombre: m[1].toLowerCase(), i: m.index ?? 0 }));
    const out: Record<string, string[] | null> = {};
    marcas.forEach((m, k) => {
      let cuerpo = limpio.slice(m.i, marcas[k + 1]?.i ?? undefined);
      // En el parche cuenta el fragmento NUEVO (en el rollback, v_new es el viejo).
      const nuevo = /v_new\s+text\s*:=\s*\$frag\$([\s\S]*?)\$frag\$/i.exec(cuerpo);
      if (nuevo) cuerpo = nuevo[1];
      const g = /fn_assistant_exigir\s*\(\s*p_organization_id\s*,\s*(?:p_user_id|auth\.uid\(\))\s*,\s*array\[([^\]]*)\]\s*\)/i.exec(cuerpo);
      out[m.nombre] = g ? [...g[1].matchAll(/'([^']+)'/g)].map((x) => x[1]) : null;
    });
    return out;
  }

  function migracionesDesde(): string[] {
    return fs.readdirSync(DIR).filter((n) => n.endsWith('.sql') && n.slice(0, 14) >= DESDE).sort();
  }

  function guardasVigentes(): Record<string, string[] | null> {
    const out: Record<string, string[] | null> = {};
    for (const f of migracionesDesde()) Object.assign(out, codigosDeLaGuarda(readFile(path.join(DIR, f))));
    return out;
  }

  test('la migración existe con su rollback, y el rollback borra la guarda', () => {
    expect(fs.existsSync(path.join(DIR, `${MIGRACION}.sql`))).toBe(true);
    const rb = path.join(REPO_ROOT, 'supabase', 'rollbacks', `${MIGRACION}_rollback.sql`);
    expect(fs.existsSync(rb)).toBe(true);
    expect(readFile(rb)).toMatch(/drop\s+function\s+if\s+exists\s+public\.fn_assistant_exigir/i);
  });

  test('el detector lee el parche y la definición completa, y marca la que no lleva guarda', () => {
    const parche = "v_oid oid := 'public.assistant_x(integer)'::regprocedure; v_old text := $frag$\nbegin\n$frag$; v_new text := $frag$\nbegin\n  perform public.fn_assistant_exigir(p_organization_id, p_user_id, array['pos.create']);\n$frag$;";
    const completa = "create or replace function public.assistant_y(p integer) returns void as $$ begin perform public.fn_assistant_exigir(p_organization_id, auth.uid(), array['a', 'b']); end $$;";
    const sin = 'create or replace function public.assistant_z(p integer) returns void as $$ begin null; end $$;';
    expect(codigosDeLaGuarda(parche + completa + sin)).toEqual({ assistant_x: ['pos.create'], assistant_y: ['a', 'b'], assistant_z: null });
  });

  test('las once assistant_* conocidas quedan con guarda', () => {
    const vigentes = guardasVigentes();
    const esperadas = [...new Set(Object.values(RPC_POR_HERRAMIENTA).flat())].sort();
    for (const fn of esperadas) expect([fn, vigentes[fn]]).toEqual([fn, expect.any(Array)]);
    expect(Object.keys(vigentes).sort()).toEqual(esperadas);
  });

  test('ninguna migración nueva define una assistant_* sin guarda ni sin revocar anon, ni le da EXECUTE a anon', () => {
    const ofensores: string[] = [];
    for (const f of migracionesDesde()) {
      const sql = readFile(path.join(DIR, f));
      const sinComentarios = sql.replace(/^\s*--.*$/gm, '');
      for (const [nombre, codigos] of Object.entries(codigosDeLaGuarda(sql))) {
        if (!codigos || codigos.length === 0) ofensores.push(`${f}: ${nombre} sin fn_assistant_exigir`);
        const revoke = new RegExp(`revoke\\s+execute\\s+on\\s+function\\s+public\\.${nombre}\\s*\\([^)]*\\)\\s+from\\s+public\\s*,\\s*anon`, 'i');
        if (!revoke.test(sinComentarios)) ofensores.push(`${f}: ${nombre} sin revoke de public y anon`);
      }
      for (const m of sinComentarios.matchAll(/grant\s+[^;]*\bon\s+function\s+public\.(assistant_\w+)[^;]*\bto\s+[^;]*\banon\b/gi)) {
        ofensores.push(`${f}: GRANT a anon sobre ${m[1]}`);
      }
    }
    expect(ofensores).toEqual([]);
  });

  test('la base admite todo permiso que la herramienta del asistente admite (no ofrece lo que luego rechaza)', () => {
    const vigentes = guardasVigentes();
    const herramientas: Array<{ name: string; permissions: readonly string[] }> = [
      ...VENTAS_TOOLS, ...COMPRAS_TOOLS, ...CARGA_MASIVA_TOOLS, ...FACTURAS_TOOLS,
      ...Object.values(ACTION_CATALOG).map((d) => ({ name: d.type, permissions: d.permissions })),
    ];
    const faltan: string[] = [];
    for (const [herramienta, rpcs] of Object.entries(RPC_POR_HERRAMIENTA)) {
      const t = herramientas.find((h) => h.name === herramienta);
      expect([herramienta, Boolean(t)]).toEqual([herramienta, true]);
      for (const rpc of rpcs) {
        for (const codigo of t!.permissions) {
          if (!(vigentes[rpc] ?? []).includes(codigo)) faltan.push(`${herramienta} → ${rpc}: ${codigo}`);
        }
      }
    }
    expect(faltan).toEqual([]);
  });

  test('ninguna herramienta que registra facturas se conforma con finance.view', () => {
    for (const t of FACTURAS_TOOLS) {
      expect([t.name, t.permissions.includes('finance.view')]).toEqual([t.name, false]);
    }
  });

  test('src/ solo llama a assistant_* que pasaron por la guarda', () => {
    const vigentes = guardasVigentes();
    const llamadas = new Set<string>();
    for (const f of walkDir(SRC_ROOT)) {
      if (f.includes('__tests__')) continue;
      for (const m of readFile(f).matchAll(/\.rpc\(\s*['"`](assistant_\w+)['"`]/g)) llamadas.add(m[1]);
    }
    expect(llamadas.size).toBeGreaterThan(0);
    expect([...llamadas].filter((n) => !vigentes[n]).sort()).toEqual([]);
  });
});

// === Caso 42: números de prueba del agente de voz — exención en UN punto ===
//
// 2026-09-30. Un número de prueba interno (`crm_voice_test_numbers`) exime SOLO
// del tope semanal de la Ley 2300. Si la consulta de la exención se colara en
// otro sitio (el despachador, la cola, una ruta), podría acabar eximiendo de la
// franja horaria, del RNE o de los topes diarios. Por eso: la RPC la llama solo
// `numerosPrueba.ts`, `esNumeroPrueba` lo usa solo `cumplimiento.ts`, y
// `evaluarTopeSemanal` solo se invoca dentro de `decidirContactoLey2300`, que
// evalúa el horario SIEMPRE, con o sin exención.
describe('42. Voz: la exención por número de prueba vive en un solo punto y no toca el horario', () => {
  const produccion = () => walkDir(SRC_ROOT).filter((f) => !isExcluded(f));

  test('solo numerosPrueba.ts llama a fn_voz_es_numero_prueba y solo cumplimiento.ts usa esNumeroPrueba', () => {
    const rpc: string[] = [];
    const uso: string[] = [];
    for (const f of produccion()) {
      const src = stripAllComments(readFile(f));
      if (/fn_voz_es_numero_prueba/.test(src)) rpc.push(rel(f));
      if (/\besNumeroPrueba\s*\(/.test(src)) uso.push(rel(f));
    }
    expect(rpc).toEqual(['lib/services/crm/voiceAgent/numerosPrueba.ts']);
    expect(uso.sort()).toEqual(['lib/services/crm/voiceAgent/cumplimiento.ts', 'lib/services/crm/voiceAgent/numerosPrueba.ts']);
  });

  test('evaluarTopeSemanal solo se invoca desde decidirContactoLey2300, que siempre evalúa la franja horaria', () => {
    const llamadas: string[] = [];
    for (const f of produccion()) {
      const src = stripAllComments(readFile(f));
      llamadas.push(...Array.from(src.matchAll(/\bevaluarTopeSemanal\s*\(/g), () => rel(f)));
    }
    // La definición y la única invocación, ambas en ley2300.ts.
    expect(llamadas).toEqual(['lib/services/crm/voiceAgent/ley2300.ts', 'lib/services/crm/voiceAgent/ley2300.ts']);
    const ley = stripAllComments(readFile(path.join(SRC_ROOT, 'lib/services/crm/voiceAgent/ley2300.ts')));
    const cuerpo = ley.slice(ley.indexOf('export function decidirContactoLey2300'), ley.indexOf('export function describirMotivoLey2300'));
    // La franja se evalúa FUERA del bloque condicionado a la exención.
    expect(cuerpo).toMatch(/\n  if \(!ventanaLey2300Abierta\(p\.ahora, zona\)\)/);
  });

  test('la tabla no se escribe con el cliente de servicio: la ruta usa la sesión y la RLS vuelve a exigir admin', () => {
    const ruta = stripAllComments(readFile(path.join(SRC_ROOT, 'app/api/crm/settings/telephony/test-numbers/route.ts')));
    expect(ruta).not.toMatch(/getServiceClient|createServiceClient|service_role/);
    // POST y DELETE exigen admin. GET no (2026-11-15, Figma 1811:908572 «Sin
    // permiso (solo lectura)»): un miembro ve la lista, que la RLS de SELECT ya
    // le dejaba leer, y la ruta le dice `puedeEditar` con el criterio de admin.
    expect((ruta.match(/\{\s*admin:\s*true\s*\}/g) ?? []).length).toBe(2);
    expect(ruta).toMatch(/puedeEditar\]\s*=\s*await Promise\.all\(\[[\s\S]*?hasOrgAdminOrPermission\(ctx\)/);
  });
});

// Auditoría de Organización 2026-10 (docs/acceso/AUDITORIA-ORGANIZACION-2026-10.md):
// P0-8 — un dominio solo queda `verified` en el servidor, tras consultar el DNS
// (`dominioVerificacionService`); el navegador lo simulaba al tercer clic.
// P0-10 — las sucursales de un miembro se asignan con UNA RPC transaccional
// (`fn_miembro_asignar_sucursales` vía `miembrosService`); el DELETE + INSERT
// desde el navegador dejaba al miembro con acceso a todas si fallaba el INSERT.
describe('Organización P0-8 y P0-10: verificación de dominio en el servidor y sucursales del miembro por RPC', () => {
  const esPrueba = (f: string) => /[\\/]__tests__[\\/]|\.test\.tsx?$/.test(f);
  const DE_NAVEGADOR = /from\s+['"]@\/lib\/supabase\/config['"]/;

  // Excepción: los subdominios del sistema (`*.goadmin.io`). Los verifica la
  // propia base (trg_organization_domains_before_insert) y el disparador de la
  // migración 20261006150200 solo admite esa forma de host.
  test('ningún archivo con el cliente del navegador marca un dominio propio como verificado', () => {
    const MARCA = /from\(\s*['"]organization_domains['"]\s*\)[\s\S]{0,400}?\.(?:update|insert|upsert)\(\s*(\{[^}]*\bstatus\s*:\s*(?:['"]verified['"]|\w+\s*\?\s*['"]verified['"])[^}]*\})/g;
    const ofensores = walkDir(SRC_ROOT)
      .filter((f) => !esPrueba(f))
      .filter((f) => {
        const s = stripAllComments(readFile(f));
        if (!DE_NAVEGADOR.test(s)) return false;
        return [...s.matchAll(MARCA)].some((m) => !/domain_type\s*:\s*['"]system_subdomain['"]/.test(m[1]));
      })
      .map(rel);
    expect(ofensores).toEqual([]);
  });

  test('la verificación de dominios llama a la ruta del servidor', () => {
    const s = stripAllComments(readFile(path.join(SRC_ROOT, 'lib/services/domainService.ts')));
    expect(s).toMatch(/\/api\/organizacion\/dominios\/\$\{[^}]+\}\/verificar/);
    expect(s).not.toMatch(/newAttempts\s*>=\s*3/);
  });

  test('BranchAssignmentModal no borra ni inserta member_branches: usa la RPC', () => {
    const s = stripAllComments(readFile(path.join(SRC_ROOT, 'components/organization/BranchAssignmentModal.tsx')));
    expect(s).not.toMatch(/from\(\s*['"]member_branches['"]\s*\)\s*\.(?:delete|insert|upsert)\(/);
    expect(s).toMatch(/asignarSucursalesMiembro\(/);
  });
});

// Paquete E (pedido web de restaurante, 2026-10-07): el navegador no marca un
// pedido web como pagado. El cobro en el local va por la RPC
// `fn_cobrar_pedido_web_en_caja` (factura, pago del cajero, venta dentro de la
// caja de la sede). El único respaldo es
// `webOrderConfirmationService.marcarPagadoSinCaja`, y solo se usa cuando la
// base aún no tiene esa función (código FUNCION_AUSENTE: migración E4 pendiente).
// Antes, «Marcar como pagado» escribía `payment_status='paid'` sin factura ni
// caja y el dinero no aparecía en el arqueo.
describe('Paquete E: la UI de Pedidos online no escribe web_orders.payment_status = paid', () => {
  const RAICES = ['app/app/pos/pedidos-online', 'components/pos/pedidos-online'];
  const archivosUi = () =>
    RAICES.flatMap((r) => walkDir(path.join(SRC_ROOT, r))).filter((f) => !/[\\/]__tests__[\\/]/.test(f));

  test('ninguna pantalla de Pedidos online escribe payment_status paid ni llama updatePaymentStatus(…, paid)', () => {
    const ofensores = archivosUi()
      .filter((f) => {
        const src = readFile(f);
        return /payment_status\s*:\s*['"]paid['"]/.test(src) || /updatePaymentStatus\([^)]*['"]paid['"]/.test(src);
      })
      .map(rel);
    expect(ofensores).toEqual([]);
  });

  test('el respaldo sin caja solo se llama en la rama FUNCION_AUSENTE', () => {
    const ofensores: string[] = [];
    for (const f of archivosUi()) {
      const src = readFile(f);
      let i = src.indexOf('marcarPagadoSinCaja(');
      while (i >= 0) {
        if (!src.slice(Math.max(0, i - 300), i).includes("'FUNCION_AUSENTE'")) ofensores.push(rel(f));
        i = src.indexOf('marcarPagadoSinCaja(', i + 1);
      }
    }
    expect(ofensores).toEqual([]);
  });

  // Revisión del paquete E (2026-10-06): la regla anterior solo veía
  // `.update({ payment_status: 'paid'` al INICIO del objeto, así que
  // `.update({ status: 'confirmed', payment_status: 'paid', … })` pasaba. Ahora
  // se lee el objeto completo de cada `.update({…})` sobre web_orders.
  const updatesWebOrdersPagado = (src: string): number[] => {
    const indices: number[] = [];
    const re = /\.update\(\s*\{/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(src))) {
      const inicio = m.index + m[0].length - 1;
      let nivel = 0;
      let fin = inicio;
      for (let j = inicio; j < src.length; j++) {
        if (src[j] === '{') nivel++;
        else if (src[j] === '}') {
          nivel--;
          if (nivel === 0) {
            fin = j;
            break;
          }
        }
      }
      const cuerpo = src.slice(inicio, fin + 1);
      const antes = src.slice(Math.max(0, m.index - 400), m.index);
      const esWebOrders = /from\(\s*['"]web_orders['"]\s*\)[^;]*$/.test(antes);
      if (esWebOrders && /payment_status\s*:\s*['"]paid['"]/.test(cuerpo)) indices.push(m.index);
    }
    return indices;
  };
  const funcionQueContiene = (src: string, indice: number): string | null => {
    const re = /\n {2}(?:private )?async (\w+)\(/g;
    let nombre: string | null = null;
    let m: RegExpExecArray | null;
    while ((m = re.exec(src)) && m.index < indice) nombre = m[1];
    return nombre;
  };

  test('el detector ve payment_status paid en cualquier posición del objeto', () => {
    const src = "await supabase\n  .from('web_orders')\n  .update({\n    status: 'confirmed',\n    payment_status: 'paid',\n  })";
    expect(updatesWebOrdersPagado(src)).toHaveLength(1);
    expect(updatesWebOrdersPagado("supabase.from('web_orders').update({ status: 'confirmed' })")).toHaveLength(0);
  });

  test('ninguna pantalla de Pedidos online escribe payment_status paid en ninguna posición del update', () => {
    const ofensores = archivosUi().filter((f) => updatesWebOrdersPagado(stripAllComments(readFile(f))).length > 0).map(rel);
    expect(ofensores).toEqual([]);
  });

  test('el servicio cobra por la RPC de caja; los únicos updates a paid son los respaldos sin E4', () => {
    const src = stripAllComments(readFile(path.join(SRC_ROOT, 'lib', 'services', 'webOrderConfirmationService.ts')));
    expect(src).toMatch(/rpc\('fn_cobrar_pedido_web_en_caja'/);
    const funciones = updatesWebOrdersPagado(src).map((i) => funcionQueContiene(src, i));
    // marcarPagadoSinCaja: respaldo de «Marcar como pagado» sin E4.
    // confirmarCompleto: pedido ya pagado en línea, o la casilla del diálogo sin E4.
    expect([...new Set(funciones)].sort()).toEqual(['confirmarCompleto', 'marcarPagadoSinCaja']);
    expect(funciones.filter((f) => f === 'marcarPagadoSinCaja')).toHaveLength(1);
    // La casilla «Marcar como pagado» del diálogo pasa por la caja cuando E4 existe,
    // en los dos caminos de confirmación. (SG-40: confirmOrder solo decide si el pedido está pagado
    // al 100 % con el anticipo y delega en confirmarSinSG40, que es el camino de siempre.)
    for (const nombre of ['confirmarSinSG40', 'confirmarCompleto']) {
      const desde = src.indexOf(`async ${nombre}(`);
      const cuerpo = src.slice(desde, src.indexOf('\n  }\n', desde));
      expect(cuerpo).toMatch(/cobroEnCajaDisponible\(\)/);
      expect(cuerpo).toMatch(/this\.cobrarEnCaja\(/);
    }
  });
});

describe('43. Teléfono: un solo componente (kit/PhoneInput) en toda la app', () => {
  // El dueño vio en Dominios › titular un `<Input type="tel">` suelto («+57 313…»
  // escrito a mano) y en el alta de organización el selector de país con otro
  // alto que el resto de campos. Todo teléfono pasa por `kit/PhoneInput` (o
  // `kit/PhoneField`, que lo envuelve). Excepciones:
  // - `kit/PhoneInput.tsx`: es el propio componente.
  // - `voice/dock/Keypad.tsx`: marcador del softphone; escribe dígitos y DTMF
  //   (`*`, `#`), no es un campo de formulario.
  const PERMITIDOS = new Set(['components/kit/PhoneInput.tsx', 'components/voice/dock/Keypad.tsx']);
  const archivos = [path.join(SRC_ROOT, 'components'), path.join(SRC_ROOT, 'app')]
    .flatMap((d) => walkDir(d))
    .filter((f) => f.endsWith('.tsx') && !isExcluded(f));

  test('ningún formulario declara su propio input type="tel"', () => {
    const infractores = archivos
      .filter((f) => !PERMITIDOS.has(rel(f)))
      .filter((f) => /type=["']tel["']|tipo:\s*'tel'/.test(stripAllComments(readFile(f))))
      .map(rel);
    expect(infractores).toEqual([]);
  });

  test('ui/phone-input y kit/acceso/PhoneField solo reexportan el kit', () => {
    const ui = readFile(path.join(SRC_ROOT, 'components/ui/phone-input.tsx'));
    const acceso = readFile(path.join(SRC_ROOT, 'components/kit/acceso/PhoneField.tsx'));
    for (const contenido of [ui, acceso]) {
      const codigo = stripAllComments(contenido).trim();
      expect(codigo.split('\n').every((l) => !l.trim() || /^export\s/.test(l.trim()))).toBe(true);
    }
  });
});

describe('44. Detalles en celular: una sola «←», la del MobileHeader del shell', () => {
  // En el celular (< lg) el shell pinta el MobileHeader en modo página: «←» +
  // título (Figma `02 Componentes` › MobileHeader 48:2550). Una pantalla de
  // detalle con su propio botón «←»/«Volver» visible bajo lg dibuja una
  // segunda flecha que vuelve al mismo sitio, una encima de la otra.
  //
  // La regla: en una página de detalle (ruta con segmento dinámico, que no sea
  // formulario) y en los componentes que importa (dos niveles), todo
  // `<ArrowLeft>` va dentro de un elemento con `hidden lg:…` (la flecha propia
  // solo existe desde lg), o la cabecera es `PageHeader` del kit, que en
  // celular no se dibuja. El título se publica con `useCabeceraMovil`.
  //
  // Solo desaparece la flecha: badges, subtítulos, montos y acciones de la
  // cabecera siguen visibles en celular.
  //
  // Excepciones (archivo → flechas visibles permitidas):
  // - Estados «no encontrado» sin cabecera: el botón «Volver a …» es la única
  //   acción de la pantalla vacía, no una segunda barra.
  // - Asistentes y diálogos: «Atrás» entre pasos, no vuelve a la página padre.
  const PERMITIDAS: Record<string, number> = {
    // `app/app/hrm/empleados/[id]/page.tsx` salió el 2026-11-15: la ficha nueva usa
    // `PageHeader` y su «no encontrado» es un `EmptyState`, sin flecha propia.
    // `app/app/hrm/turnos/[id]/page.tsx` salió el 2026-11-16: la programación semanal (Figma 20.8)
    // reemplazó al detalle del turno, que ahora redirige.
    'app/app/pos/pedidos-online/[id]/components/OrderNotFoundState.tsx': 1, // pedido no encontrado
    'components/pms/checkout/CheckoutDialog.tsx': 1, // «Atrás» entre pasos del diálogo
    // `components/pos/promociones/nuevo/PromotionWizard.tsx` salió el 2026-11-24: Promociones V2
    // (Figma A2 2999:193484) es una sola pantalla, sin «Anterior» entre pasos.
    // «Atrás» entre los pasos del editor de agente (hoja lateral): desde el 2026-11-21 el primer
    // paso muestra «Cancelar» y los demás «Atrás»; no vuelve a la página padre.
    'components/crm/agentes/AgentEditorDialog.tsx': 1,
  };
  const APP = path.join(SRC_ROOT, 'app', 'app');
  const FORMULARIO = new Set(['nuevo', 'nueva', 'crear', 'editar', 'new', 'edit', 'create']);
  const FUERA = /\/components\/(ui|kit|shell|common)\//;
  const arboles = new Map<string, ts.SourceFile>();

  function arbol(f: string, fuente?: string): ts.SourceFile {
    if (fuente !== undefined) return ts.createSourceFile(f, fuente, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    if (!arboles.has(f)) arboles.set(f, ts.createSourceFile(f, readFile(f), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX));
    return arboles.get(f)!;
  }

  function resolver(spec: string, desde: string): string | null {
    let base: string;
    if (spec.startsWith('@/')) base = path.join(SRC_ROOT, spec.slice(2));
    else if (spec.startsWith('.')) base = path.resolve(path.dirname(desde), spec);
    else return null;
    for (const c of [base, `${base}.tsx`, `${base}.ts`, path.join(base, 'index.tsx'), path.join(base, 'index.ts')]) {
      if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
    }
    return null;
  }

  const esBarril = (f: string) => /[\\/]index\.tsx?$/.test(f);

  /** Componentes .tsx que importa el archivo; de un barril, solo los módulos de los nombres importados. */
  function dependencias(f: string): string[] {
    const out: string[] = [];
    for (const st of arbol(f).statements) {
      if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier) || st.importClause?.isTypeOnly) continue;
      const r = resolver(st.moduleSpecifier.text, f);
      if (!r) continue;
      if (!esBarril(r)) {
        if (r.endsWith('.tsx')) out.push(r);
        continue;
      }
      const c = st.importClause;
      const nombres: string[] = c?.name ? ['default'] : [];
      if (c?.namedBindings && ts.isNamedImports(c.namedBindings)) {
        c.namedBindings.elements.forEach((e) => nombres.push((e.propertyName ?? e.name).text));
      }
      for (const ex of arbol(r).statements) {
        if (!ts.isExportDeclaration(ex) || !ex.moduleSpecifier || !ts.isStringLiteral(ex.moduleSpecifier)) continue;
        const destino = resolver(ex.moduleSpecifier.text, r);
        if (!destino?.endsWith('.tsx')) continue;
        const exporta = !ex.exportClause || (ts.isNamedExports(ex.exportClause) && ex.exportClause.elements.some((e) => nombres.includes(e.name.text)));
        if (exporta) out.push(destino);
      }
    }
    return out.filter((x) => !FUERA.test(x.replace(/\\/g, '/')));
  }

  const ocultaEnCelular = (clases: string) =>
    /(^|[\s'"`])hidden([\s'"`]|$)/.test(clases) && /\blg:(block|flex|inline-flex|inline|inline-block|grid)\b/.test(clases);

  /** Líneas de los `<ArrowLeft>` sin un ancestro `hidden lg:…`: visibles en celular. */
  function flechasVisibles(f: string, fuente?: string): number[] {
    const sf = arbol(f, fuente);
    const lineas: number[] = [];
    const visitar = (n: ts.Node) => {
      if ((ts.isJsxSelfClosingElement(n) || ts.isJsxOpeningElement(n)) && n.tagName.getText(sf) === 'ArrowLeft') {
        let oculta = false;
        for (let p: ts.Node | undefined = n.parent; p && !oculta; p = p.parent) {
          const apertura = ts.isJsxElement(p) ? p.openingElement : null;
          if (!apertura) continue;
          const clases = apertura.attributes.properties
            .filter((a): a is ts.JsxAttribute => ts.isJsxAttribute(a) && a.name.getText(sf) === 'className' && !!a.initializer)
            .map((a) => a.initializer!.getText(sf))
            .join(' ');
          oculta = ocultaEnCelular(clases);
        }
        if (!oculta) lineas.push(sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1);
      }
      ts.forEachChild(n, visitar);
    };
    visitar(sf);
    return lineas;
  }

  function paginasDeDetalle(dir: string, out: string[] = []): string[] {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) paginasDeDetalle(p, out);
      else if (e.name === 'page.tsx') {
        const segmentos = path.relative(APP, p).split(path.sep);
        if (segmentos.some((s) => /^\[.+\]$/.test(s)) && !segmentos.some((s) => FORMULARIO.has(s))) out.push(p);
      }
    }
    return out;
  }

  /** archivo → flechas visibles en celular, en todas las páginas de detalle y lo que importan. */
  function flechasPorArchivo(): Map<string, number> {
    const resultado = new Map<string, number>();
    const vistos = new Set<string>();
    for (const pagina of paginasDeDetalle(APP)) {
      const cola: Array<[string, number]> = [[pagina, 0]];
      while (cola.length) {
        const [f, nivel] = cola.shift()!;
        if (vistos.has(f)) continue;
        vistos.add(f);
        const n = flechasVisibles(f).length;
        if (n) resultado.set(rel(f), n);
        if (nivel < 2) dependencias(f).forEach((d) => cola.push([d, nivel + 1]));
      }
    }
    return resultado;
  }

  test('el detector ve la flecha visible y respeta la oculta bajo lg', () => {
    const visible = '<Link href="/x"><Button variant="ghost"><ArrowLeft className="h-5 w-5" /></Button></Link>';
    const oculta = '<Link href="/x" className="hidden lg:block"><Button><ArrowLeft /></Button></Link>';
    const ocultaFila = '<div className="hidden lg:flex mb-4"><Button onClick={volver}><ArrowLeft />Volver</Button></div>';
    const soloEscritorio = '<Button className="hidden md:inline-flex"><ArrowLeft /></Button>';
    expect(flechasVisibles('a.tsx', `const a = ${visible};`)).toEqual([1]);
    expect(flechasVisibles('b.tsx', `const b = ${oculta};`)).toEqual([]);
    expect(flechasVisibles('c.tsx', `const c = ${ocultaFila};`)).toEqual([]);
    // `md:` no basta: entre 768 y 1023 px el shell sigue pintando el MobileHeader.
    expect(flechasVisibles('d.tsx', `const d = ${soloEscritorio};`)).toEqual([1]);
  });

  test('ninguna pantalla de detalle dibuja su propia «←» en celular (salvo la allow-list documentada)', () => {
    const infractores = [...flechasPorArchivo()]
      .filter(([archivo, n]) => n > (PERMITIDAS[archivo] ?? 0))
      .map(([archivo, n]) => `${archivo} (${n} visibles)`);
    expect(infractores).toEqual([]);
  });

  test('la allow-list no tiene entradas viejas', () => {
    const encontradas = flechasPorArchivo();
    const viejas = Object.keys(PERMITIDAS).filter((archivo) => (encontradas.get(archivo) ?? 0) === 0);
    expect(viejas).toEqual([]);
  });
});

/**
 * 45. Logística 1b (domiciliario y vehículo, migración 20261125044314): la hoja «Asignar» no
 * vuelve a ofrecer «Sin vehículo (el del domiciliario)» (que dejaba `vehicle_id` en null), y la
 * asignación y las reglas siguen en la base (la pantalla no compara el PIN ni decide el bloqueo).
 */
describe('45. Logística 1b: el vehículo del envío lo decide la base', () => {
  const leer = (rel: string) => fs.readFileSync(path.join(SRC_ROOT, rel), 'utf8');

  test('la hoja «Asignar» no usa la opción vieja «ninguno» ni manda un vehículo null escondido', () => {
    const hoja = leer('components/logistica/asignar/HojaAsignarDomiciliario.tsx');
    expect(hoja).not.toMatch(/vehiculo\.ninguno/);
    expect(hoja).not.toMatch(/vehiculo === 'ninguno'/);
    expect(hoja).toMatch(/revisarAsignacion\(/);
  });

  test('la pantalla no valida el PIN del supervisor: solo lo envía a la RPC', () => {
    const dialogo = leer('components/logistica/asignar/DialogoExcepcionAsignacion.tsx');
    expect(dialogo).not.toMatch(/hr_credentials|crypt\(|lookup_hash/);
    const servicio = leer('lib/services/deliveryIntegrationService.ts');
    expect(servicio).toMatch(/p_pin: opciones\.excepcion\?\.pin/);
  });

  test('ningún archivo de src/ escribe vehicles.current_driver_id desde la asignación de Logística', () => {
    for (const rel of ['lib/services/deliveryIntegrationService.ts', 'lib/services/logistica/enviosService.ts', 'components/logistica/asignar/HojaAsignarDomiciliario.tsx']) {
      expect(leer(rel)).not.toMatch(/current_driver_id\s*:/);
    }
  });
});

/**
 * 46. Pedido web con NIT: la factura, su cartera y su nota crédito van a nombre del adquiriente
 * (la empresa del NIT), que resuelve UNA función de la base: `fn_web_order_cliente_factura`
 * (migración 20261125170000). El ERP la llama por `clienteFacturaPedidoWebId`; ninguna vía que
 * cree invoice_sales o accounts_receivable desde un pedido web vuelve a usar el cliente del pedido
 * (la persona) a secas, ni reimplementa la regla leyendo billing_data en Node.
 */
describe('46. Pedido web con NIT: factura y cartera a nombre de la empresa', () => {
  const leer = (rel: string) => fs.readFileSync(path.join(SRC_ROOT, rel), 'utf8');

  test('las confirmaciones facturan y crean la cartera con el adquiriente, no con la persona', () => {
    const servidor = leer('lib/services/webOrderServerConfirmation.ts');
    expect(servidor).toMatch(/clienteFacturaPedidoWebId\(supabase, order\.id, customerId\)/);
    expect(servidor).toMatch(/customer_id: clienteFactura,\s*\n\s*sale_id: saleId,\s*\n\s*number: invoiceNumber/);
    expect(servidor).not.toMatch(/customer_id: customerId,\s*\n\s*sale_id: saleId/);

    const navegador = leer('lib/services/webOrderConfirmationService.ts');
    expect(navegador.match(/clienteFacturaPedidoWebId\(supabase, order\.id/g) ?? []).toHaveLength(2);
    expect(navegador).not.toMatch(/customer_id: order\.customer_id \|\| null,\s*\n\s*sale_id: saleId/);
    expect(navegador).not.toMatch(/customer_id: order\.customer_id!,/);
  });

  test('la nota crédito del pedido usa el cliente de la factura que revierte', () => {
    const nota = leer('lib/services/webOrderCreditNote.ts');
    expect(nota).toMatch(/customer_id: originalInvoice\?\.customer_id \|\| order\.customer_id \|\| null/);
  });

  test('la regla vive en la base: solo el helper llama a la RPC y nadie lee billing_data.customer_id para facturar', () => {
    const helper = leer('lib/pos/pedidosWeb/adquirientePedido.ts');
    expect(helper).toMatch(/rpc\('fn_web_order_cliente_factura'/);
    for (const rel of ['lib/services/webOrderServerConfirmation.ts', 'lib/services/webOrderConfirmationService.ts', 'lib/services/webOrderCreditNote.ts']) {
      const fuente = leer(rel);
      expect(fuente).not.toMatch(/fn_web_order_cliente_factura/);
      expect(fuente).not.toMatch(/billing_data/);
    }
  });
});

describe('43. Ventas y facturas: el embed de customers lleva la FK (!customer_id)', () => {
  // Desde la migración 20261125200000 (`contact_customer_id`, «Facturar a»),
  // `sales` e `invoice_sales` tienen DOS FKs hacia `customers`. Un embed sin
  // hint (`customers(...)`) hace que PostgREST responda PGRST201 y la lectura
  // entera falle: así dejaron de imprimirse y descargarse las facturas
  // (/api/documentos) y de leerse la cola de facturación electrónica.
  const SIN_HINT = /customers\s*(!inner)?\s*\(/;

  /** Contenido entre el paréntesis que abre en `inicio` y su cierre. */
  function hastaCierre(texto: string, inicio: number): string {
    let nivel = 0;
    for (let i = inicio; i < texto.length; i++) {
      if (texto[i] === '(') nivel++;
      else if (texto[i] === ')' && --nivel === 0) return texto.slice(inicio + 1, i);
    }
    return texto.slice(inicio + 1);
  }

  it('ningún select de sales/invoice_sales (directo o anidado) embebe customers sin hint', () => {
    const archivos = [
      ...walkDir(SRC_ROOT),
      ...walkDir(path.join(REPO_ROOT, 'supabase', 'functions')),
    ].filter((f) => !isExcluded(f));
    const violaciones: string[] = [];
    for (const archivo of archivos) {
      const fuente = readFile(archivo);
      if (!/sales/.test(fuente) || !SIN_HINT.test(fuente)) continue;
      const linea = (i: number) => fuente.slice(0, i).split('\n').length;

      // 1. .from('sales' | 'invoice_sales').select(<literal o constante del archivo>)
      for (const m of fuente.matchAll(/\.from\(\s*['"`](sales|invoice_sales)['"`]\s*\)/g)) {
        const tramo = fuente.slice(m.index ?? 0, (m.index ?? 0) + 1500);
        const sel = /\.select\(\s*(?:(['"`])([\s\S]*?)\1|([A-Za-z_]\w*)\s*[,)])/.exec(tramo);
        if (!sel) continue;
        let cuerpo = sel[2] ?? '';
        if (sel[3]) {
          const def = new RegExp(String.raw`const\s+${sel[3]}\s*=\s*(['"${'`'}])([\s\S]*?)\1`).exec(fuente);
          cuerpo = def?.[2] ?? '';
        }
        if (SIN_HINT.test(cuerpo)) violaciones.push(`${rel(archivo)}:${linea(m.index ?? 0)} (${m[1]})`);
      }

      // 2. Embeds anidados: invoice:invoice_sales(...customers(...)) o sales!inner(...)
      for (const m of fuente.matchAll(/(?:^|[^\w.'"`])(invoice_sales|sales)(?:![a-z_]+)*\s*\(/g)) {
        const abre = (m.index ?? 0) + m[0].length - 1;
        if (SIN_HINT.test(hastaCierre(fuente, abre))) violaciones.push(`${rel(archivo)}:${linea(abre)} (embed ${m[1]})`);
      }
    }
    expect(violaciones).toEqual([]);
  });
});
