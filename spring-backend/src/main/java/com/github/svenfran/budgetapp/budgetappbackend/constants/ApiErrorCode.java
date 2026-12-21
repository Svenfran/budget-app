package com.github.svenfran.budgetapp.budgetappbackend.constants;

/**
 * Maschinenlesbare Fehlercodes der API (DIV-108). Clients, die {@code X-Error-Format: json} senden, bekommen sie im
 * Fehlerbody {@code {code, message, details?}}. Die Namen sind Teil des Vertrags mit dem Frontend: Umbenennen nur
 * zusammen mit dem Frontend. Zuordnung Exception → Code: {@code RestResponseEntityExceptionHandler.ERROR_CODES}.
 */
public enum ApiErrorCode {

    // 404
    CART_NOT_FOUND,
    CATEGORY_NOT_FOUND,
    USER_NOT_FOUND,
    GROUP_NOT_FOUND,
    SHOPPING_LIST_NOT_FOUND,
    SHOPPING_ITEM_NOT_FOUND,
    SHOPPING_LIST_NOT_IN_GROUP,
    SHOPPING_ITEM_NOT_IN_LIST,
    CATEGORY_NOT_IN_GROUP,
    CATEGORY_IN_USE,
    SETTLEMENT_NOT_FOUND,
    /** Einladungscode unbekannt, ungültig oder Gruppe gelöscht (DIV-125). */
    INVITATION_INVALID,

    // 400
    CART_CATEGORY_NOT_FOUND,
    EMAIL_ALREADY_EXISTS,
    INVALID_EMAIL,
    DEVICE_ID_REQUIRED,
    NOT_AUTHENTICATED_USER,
    INCORRECT_PASSWORD,
    DATE_NOT_WITHIN_MEMBERSHIP,
    DATE_PURCHASED_REQUIRED,
    DATE_PURCHASED_IN_FUTURE,
    USER_NAME_NOT_ALLOWED,
    SHOPPING_ITEM_MOVE_WITHIN_SAME_LIST,
    INVALID_STATISTICS_REQUEST,
    INVALID_SETTLEMENT_PAYMENT,
    SETTLEMENT_CATEGORY_NOT_ALLOWED,
    UNSUPPORTED_CURRENCY,
    INVALID_AMOUNT,
    /** Update eines Einkaufs mit fehlender oder abweichender groupId; die Gruppe eines Einkaufs ist fest (DIV-48). */
    CART_GROUP_CHANGE_NOT_ALLOWED,
    /** Gruppenbeginn beim Anlegen nach dem heutigen UTC-Tag (DIV-132). */
    GROUP_START_DATE_INVALID,
    /** Body beim Erstellen eines Einladungscodes ungültig, z. B. Datum außerhalb [Gruppenbeginn, heute] (DIV-134). */
    INVITATION_COST_SHARE_START_INVALID,
    /** Neues Passwort verletzt die Passwortregel (DIV-121). */
    INVALID_PASSWORD,
    /** Reset-Code falsch, abgelaufen, verwendet oder ersetzt bzw. unbekannte Adresse (DIV-121); Grund nur im Log. */
    PASSWORD_RESET_CODE_INVALID,

    // 401 (DIV-65)
    /** Geschützter Request ohne gültige Anmeldung (Access Token fehlt, abgelaufen oder Session beendet). */
    UNAUTHENTICATED,
    /** Refresh Token unbekannt, abgelaufen, widerrufen oder bereits rotiert; der Grund steht nur im Log. */
    REFRESH_TOKEN_INVALID,

    // 403
    NOT_GROUP_OWNER,
    MEMBER_ALREADY_EXISTS,
    NOT_GROUP_MEMBER,
    NOT_GROUP_OWNER_OR_MEMBER,
    NOT_CART_OWNER,
    NOT_SETTLEMENT_PARTY,
    RECEIVER_CHANGE_NOT_ALLOWED,

    // 409
    SETTLEMENT_CART_NOT_EDITABLE,
    CURRENCY_CHANGE_CONFIRMATION_REQUIRED,
    /** Aktiver Einladungscode mit anderem Beteiligungsbeginn, ohne replaceExisting (DIV-134); details.costShareStart. */
    INVITATION_SETTINGS_CONFLICT,
    /** Beteiligungsbeginn für diesen Nutzer nicht ermittelbar: Datum außerhalb des Bereichs, Historie inkonsistent (DIV-134). */
    INVITATION_START_INVALID,
    /** Beitritt mit festem Beginn ohne passende Bestätigung (DIV-134); details.costShareStart, details.startResult. */
    INVITATION_START_CONFIRMATION_REQUIRED,

    // 410
    /** Einladung abgelaufen oder widerrufen (DIV-125). */
    INVITATION_EXPIRED,

    // 429
    /** Login-Rate-Limit (DIV-64); die Restzeit steht im Header {@code Retry-After}. */
    TOO_MANY_LOGIN_ATTEMPTS,
    /** Reset-Code gesperrt bzw. Reset-Rate-Limit (DIV-121); die Restzeit steht im Header {@code Retry-After}. */
    TOO_MANY_PASSWORD_RESET_ATTEMPTS,
    /** Rate-Limit für Vorschau/Beitritt per Einladungscode (DIV-125); Restzeit im Header {@code Retry-After}. */
    TOO_MANY_INVITATION_ATTEMPTS
}
