import { Group } from "../model/group";
import { GroupMembers } from '../groupmembers/model/groupmembers-dto';
import { DEFAULT_CURRENCY } from './currency';

export enum INIT_VALUES {
    DEFAULT = "DEFAULT",
    /** URL-Präfix der Seiten für Nutzer ohne Gruppe (Ersteinrichtung, Willkommen; DIV-112, ersetzt `no-group`). */
    ONBOARDING = "onboarding",
    SERVER_UNAVAILABLE = "server-unavailable",
    HEALTH_UP = "UP",
    HEALTH_DOWN = "DOWN"
}

/** Ersteinrichtung „Wie möchtest du Divvy nutzen?“ (DIV-114). */
export const ONBOARDING_START_URL = '/onboarding/start';
/** Willkommensbildschirm, einmalig nach der Registrierung (DIV-113). */
export const ONBOARDING_WELCOME_URL = '/onboarding/welcome';

export class Init {
    public static DEFAULT_GROUP: Group = { id: 0, name: '', dateCreated: new Date(), flag: INIT_VALUES.DEFAULT, currencyCode: DEFAULT_CURRENCY };
    public static DEFAULT_GROUP_MEMBERS: GroupMembers = { id: 0, name: '', ownerName: '', ownerId: 0, members: [], flag: INIT_VALUES.DEFAULT };
}

export enum INIT_NUMBERS {
    MAX_LENGTH = 200,
    MAX_LENGTH_50 = 50,
    /** Resync nach App-Resume nur, wenn die App länger als diese Zeit im Hintergrund war (DIV-36, D-001). */
    RESYNC_AFTER_BACKGROUND_MS = 30000,
    /** Höchstens ein Resync pro Intervall (DIV-36). */
    RESYNC_MIN_INTERVAL_MS = 60000,
    /** Health-Abfrage gilt nach dieser Zeit ohne Antwort als DOWN (Server bzw. Netz antwortet nicht). */
    HEALTH_CHECK_TIMEOUT_MS = 10000,
    /** Timeout des HTTP-Aufrufs beim Refresh (DIV-65); danach gilt der Refresh als vorübergehend gescheitert. */
    REFRESH_TIMEOUT_MS = 15000,
    /**
     * Höchstdauer eines Login-/Registrierungsversuchs inkl. Warten auf die DeviceId (DIV-65). Anmeldungen laufen
     * nacheinander; ohne Grenze würde ein hängender Versuch alle weiteren blockieren.
     */
    AUTH_ATTEMPT_TIMEOUT_MS = 15000,
    /**
     * Wartebudget der Aufrufer auf den Session-Speicher (DIV-65), gemessen ab dem Einreihen – kein Timeout des nativen
     * Zugriffs selbst. Refresh wartet so lange auf das Speichern, autoLogin auf das Laden.
     */
    STORAGE_WAIT_MS = 5000,
    /**
     * Höchstens so lange wartet der Start-Guard auf die Gruppenliste (DIV-112), danach öffnet er die Seite wie bisher;
     * bei 0 Gruppen leitet der normale Ladepfad später um.
     */
    START_GROUPS_TIMEOUT_MS = 10000,
    /** Access Token gilt für Requests nur als gültig, wenn er noch mindestens so lange läuft (DIV-65). */
    ACCESS_TOKEN_MIN_VALIDITY_MS = 30000,
    /** Mindestrestlaufzeit des Access Tokens beim WebSocket-CONNECT (DIV-65). */
    WEBSOCKET_TOKEN_MIN_VALIDITY_MS = 60000,
    /** Abhaken eines Einkaufseintrags gilt nach dieser Zeit ohne Antwort als vorübergehend gescheitert (DIV-84). */
    SHOPPING_COMPLETION_TIMEOUT_MS = 10000,
    /** Takt, in dem vorübergehend gescheiterte Haken nachgesendet werden, solange welche ausstehen (DIV-84). */
    SHOPPING_COMPLETION_RETRY_MS = 30000,
    /** Update-Prüfung beim Resume höchstens so oft (DIV-153, 1 h); nach einer gescheiterten Prüfung sofort. */
    APP_UPDATE_CHECK_INTERVAL_MS = 3600000,
    /** Abruf der App-Konfiguration gilt nach dieser Zeit ohne Antwort als gescheitert (DIV-153). */
    APP_CONFIG_TIMEOUT_MS = 10000
}

/** Preferences-Keys der Update-Hinweise (DIV-153). */
export enum APP_UPDATE_STORAGE {
    /** Letzte gültige `android`-Konfiguration vom Server (oder `null`); hält eine bekannte Sperre über Neustarts. */
    CONFIG = 'APP_UPDATE_CONFIG',
    /** `latestVersionCode`, für den der Nutzer „Später" gewählt hat. */
    DEFERRED_CODE = 'APP_UPDATE_DEFERRED_CODE'
}
