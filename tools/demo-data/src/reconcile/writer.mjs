// Ausführung von Schreiboperationen über das Journal (DIV-147, Plan 3.6). Im Dry-run werden Operationen nur
// beschrieben: kein Request, kein SQL, kein Journal-Eintrag.

export class ReconcileError extends Error {
    constructor(message) {
        super(message);
        this.name = 'ReconcileError';
    }
}

export class Writer {
    constructor({ manifest, dryRun = false, log, today }) {
        this.manifest = manifest;
        this.dryRun = dryRun;
        this.log = log;
        this.today = today;
        this.planned = [];
        this.writes = 0;
    }

    pendingFor(key) {
        const entries = this.manifest.pending().filter(e => e.key === key);
        if (entries.length > 1) throw new ReconcileError(`Journal: mehrere offene Einträge für ${key}`);
        return entries[0] ?? null;
    }

    /**
     * Schreiboperation: offenen Eintrag desselben Schlüssels weiterverwenden, sonst pending schreiben; dann request(),
     * check(Antwort) (wirft bei Abweichung, der Eintrag bleibt pending) und done mit toObject(Antwort).
     */
    async run({ key, op, group = null, target = {}, describe }, request, toObject = () => undefined, toObjects = () => ({})) {
        if (this.dryRun) {
            this.planned.push(describe);
            this.log.info(`[dry-run] ${describe}`);
            return null;
        }
        const entry = this.pendingFor(key) ?? this.manifest.begin({ key, op, group, target });
        this.log.info(describe);
        this.writes++;
        const response = await request();
        this.manifest.complete(entry.seq, { object: toObject(response), objects: toObjects(response) });
        return response;
    }

    /** Zielzustand ist bereits erreicht: offenen Eintrag ohne Request auf done setzen bzw. Objekt übernehmen. */
    settle({ key, op, group = null, target = {}, describe }, object, objects = {}) {
        if (this.dryRun) {
            this.planned.push(describe);
            this.log.info(`[dry-run] ${describe}`);
            return;
        }
        const entry = this.pendingFor(key) ?? this.manifest.begin({ key, op, group, target });
        this.log.info(describe);
        this.manifest.complete(entry.seq, { object, objects });
    }
}
