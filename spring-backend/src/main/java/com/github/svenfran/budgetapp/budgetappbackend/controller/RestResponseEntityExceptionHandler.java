package com.github.svenfran.budgetapp.budgetappbackend.controller;

import com.github.svenfran.budgetapp.budgetappbackend.constants.ApiErrorCode;
import com.github.svenfran.budgetapp.budgetappbackend.dto.ApiErrorDto;
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.*;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.hibernate.exception.ConstraintViolationException;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.AuthenticationException;
import org.springframework.web.bind.annotation.ControllerAdvice;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.context.request.WebRequest;
import org.springframework.web.servlet.mvc.method.annotation.ResponseEntityExceptionHandler;

import java.util.Map;

import static java.util.Map.entry;


/**
 * Übersetzt die fachlichen Exceptions zentral in HTTP-Antworten. Status über die sechs Handler-Listen, Fehlercode über
 * {@link #ERROR_CODES} (DIV-108).
 *
 * Fehlerformat: Mit dem Request-Header {@code X-Error-Format: json} (neue App-Versionen) ist der Body
 * {@link ApiErrorDto} {@code {code, message, details?}}. Ohne den Header bleibt er der bisherige Text der Exception –
 * ältere App-Versionen werten diesen Text aus.
 */
@ControllerAdvice
public class RestResponseEntityExceptionHandler extends ResponseEntityExceptionHandler {

    private final Logger LOG = LoggerFactory.getLogger(RestResponseEntityExceptionHandler.class);

    /** Request-Header, mit dem ein Client das JSON-Fehlerformat anfordert (auch in den CORS-allowedHeaders). */
    public static final String ERROR_FORMAT_HEADER = "X-Error-Format";
    static final String ERROR_FORMAT_JSON = "json";

    /**
     * Fehlercode je Exception-Klasse; muss jede Klasse der sechs Statushandler enthalten (RestResponseEntityExceptionHandlerSpec).
     * Exceptions mit {@link ApiErrorInfo} liefern Code und Details selbst.
     */
    static final Map<Class<? extends Exception>, ApiErrorCode> ERROR_CODES = Map.ofEntries(
            entry(CartNotFoundException.class, ApiErrorCode.CART_NOT_FOUND),
            entry(CategoryNotFoundException.class, ApiErrorCode.CATEGORY_NOT_FOUND),
            entry(UserNotFoundException.class, ApiErrorCode.USER_NOT_FOUND),
            entry(GroupNotFoundException.class, ApiErrorCode.GROUP_NOT_FOUND),
            entry(GroupIdNotFoundException.class, ApiErrorCode.GROUP_NOT_FOUND),
            entry(ShoppingListNotFoundException.class, ApiErrorCode.SHOPPING_LIST_NOT_FOUND),
            entry(ShoppingItemNotFoundException.class, ApiErrorCode.SHOPPING_ITEM_NOT_FOUND),
            entry(ShoppingListDoesNotBelongToGroupException.class, ApiErrorCode.SHOPPING_LIST_NOT_IN_GROUP),
            entry(ShoppingItemDoesNotBelongToShoppingListException.class, ApiErrorCode.SHOPPING_ITEM_NOT_IN_LIST),
            entry(CategoryBelongsNotToGroupException.class, ApiErrorCode.CATEGORY_NOT_IN_GROUP),
            entry(CategoryIsUsedByCartException.class, ApiErrorCode.CATEGORY_IN_USE),
            entry(SettlementNotFoundException.class, ApiErrorCode.SETTLEMENT_NOT_FOUND),
            entry(InvalidGroupInvitationException.class, ApiErrorCode.INVITATION_INVALID),
            entry(AddCartCategoryNotFoundException.class, ApiErrorCode.CART_CATEGORY_NOT_FOUND),
            entry(UpdateCartCategoryNotFoundException.class, ApiErrorCode.CART_CATEGORY_NOT_FOUND),
            entry(UserAlreadyExistException.class, ApiErrorCode.EMAIL_ALREADY_EXISTS),
            entry(InvalidEmailException.class, ApiErrorCode.INVALID_EMAIL),
            entry(MissingDeviceIdException.class, ApiErrorCode.DEVICE_ID_REQUIRED),
            entry(InvalidRefreshTokenException.class, ApiErrorCode.REFRESH_TOKEN_INVALID),
            entry(UserIsNotAuthenticatedUser.class, ApiErrorCode.NOT_AUTHENTICATED_USER),
            entry(WrongPasswordException.class, ApiErrorCode.INCORRECT_PASSWORD),
            entry(DatePurchasedNotWithinMembershipPeriodException.class, ApiErrorCode.DATE_NOT_WITHIN_MEMBERSHIP),
            entry(UserNameNotAllowedException.class, ApiErrorCode.USER_NAME_NOT_ALLOWED),
            entry(ShoppingItemMoveWithinSameListException.class, ApiErrorCode.SHOPPING_ITEM_MOVE_WITHIN_SAME_LIST),
            entry(InvalidStatisticsRequestException.class, ApiErrorCode.INVALID_STATISTICS_REQUEST),
            entry(InvalidSettlementPaymentException.class, ApiErrorCode.INVALID_SETTLEMENT_PAYMENT),
            entry(SettlementCategoryNotAllowedException.class, ApiErrorCode.SETTLEMENT_CATEGORY_NOT_ALLOWED),
            entry(UnsupportedCurrencyException.class, ApiErrorCode.UNSUPPORTED_CURRENCY),
            entry(InvalidAmountException.class, ApiErrorCode.INVALID_AMOUNT),
            entry(CartGroupChangeNotAllowedException.class, ApiErrorCode.CART_GROUP_CHANGE_NOT_ALLOWED),
            entry(InvalidGroupStartDateException.class, ApiErrorCode.GROUP_START_DATE_INVALID),
            entry(InvalidInvitationCostShareStartException.class, ApiErrorCode.INVITATION_COST_SHARE_START_INVALID),
            entry(InvalidPasswordException.class, ApiErrorCode.INVALID_PASSWORD),
            entry(InvalidPasswordResetCodeException.class, ApiErrorCode.PASSWORD_RESET_CODE_INVALID),
            entry(NotOwnerOfGroupException.class, ApiErrorCode.NOT_GROUP_OWNER),
            entry(MemberAlreadyExistsException.class, ApiErrorCode.MEMBER_ALREADY_EXISTS),
            entry(NotMemberOfGroupException.class, ApiErrorCode.NOT_GROUP_MEMBER),
            entry(NotOwnerOrMemberOfGroupException.class, ApiErrorCode.NOT_GROUP_OWNER_OR_MEMBER),
            entry(NotOwnerOfCartException.class, ApiErrorCode.NOT_CART_OWNER),
            entry(NotPartyOfSettlementException.class, ApiErrorCode.NOT_SETTLEMENT_PARTY),
            entry(ReceiverChangeNotAllowedException.class, ApiErrorCode.RECEIVER_CHANGE_NOT_ALLOWED),
            entry(SettlementCartNotEditableException.class, ApiErrorCode.SETTLEMENT_CART_NOT_EDITABLE),
            entry(CurrencyChangeConfirmationRequiredException.class, ApiErrorCode.CURRENCY_CHANGE_CONFIRMATION_REQUIRED),
            entry(InvitationSettingsConflictException.class, ApiErrorCode.INVITATION_SETTINGS_CONFLICT),
            entry(InvitationStartInvalidException.class, ApiErrorCode.INVITATION_START_INVALID),
            entry(InvitationStartConfirmationRequiredException.class, ApiErrorCode.INVITATION_START_CONFIRMATION_REQUIRED),
            entry(GroupInvitationExpiredException.class, ApiErrorCode.INVITATION_EXPIRED)
    );

    @ExceptionHandler(value = {
            CartNotFoundException.class,
            CategoryNotFoundException.class,
            UserNotFoundException.class,
            GroupNotFoundException.class,
            GroupIdNotFoundException.class,
            ShoppingListNotFoundException.class,
            ShoppingItemNotFoundException.class,
            ShoppingListDoesNotBelongToGroupException.class,
            ShoppingItemDoesNotBelongToShoppingListException.class,
            CategoryBelongsNotToGroupException.class,
            CategoryIsUsedByCartException.class,
            SettlementNotFoundException.class,
            InvalidGroupInvitationException.class
    })
    protected ResponseEntity<Object> handleNotFound(Exception ex, WebRequest request) {
        return buildResponse(ex, HttpStatus.NOT_FOUND, request);
    }

    @ExceptionHandler(value = {
            AddCartCategoryNotFoundException.class,
            UpdateCartCategoryNotFoundException.class,
            UserAlreadyExistException.class,
            InvalidEmailException.class,
            MissingDeviceIdException.class,
            UserIsNotAuthenticatedUser.class,
            WrongPasswordException.class,
            DatePurchasedNotWithinMembershipPeriodException.class,
            UserNameNotAllowedException.class,
            ShoppingItemMoveWithinSameListException.class,
            InvalidStatisticsRequestException.class,
            InvalidSettlementPaymentException.class,
            SettlementCategoryNotAllowedException.class,
            UnsupportedCurrencyException.class,
            InvalidAmountException.class,
            CartGroupChangeNotAllowedException.class,
            InvalidGroupStartDateException.class,
            InvalidInvitationCostShareStartException.class,
            InvalidPasswordException.class,
            InvalidPasswordResetCodeException.class
    })
    protected ResponseEntity<Object> handleBadRequest(Exception ex, WebRequest request) {
        return buildResponse(ex, HttpStatus.BAD_REQUEST, request);
    }

    /**
     * Refresh abgelehnt (DIV-65). Nicht angemeldete Requests auf geschützte Pfade beantwortet nicht dieser Handler,
     * sondern {@code config.UnauthenticatedEntryPoint} (ebenfalls 401, Code {@code UNAUTHENTICATED}).
     */
    @ExceptionHandler(value = {
            InvalidRefreshTokenException.class
    })
    protected ResponseEntity<Object> handleUnauthorized(Exception ex, WebRequest request) {
        return buildResponse(ex, HttpStatus.UNAUTHORIZED, request);
    }

    /**
     * Falsche Zugangsdaten beim Login: weiterhin 403 mit leerem Body (Frontend {@code auth-error-message.ts}, DIV-64).
     * Ohne diesen Handler landete die Exception beim Entry Point und wäre seit DIV-65 ein 401.
     */
    @ExceptionHandler(AuthenticationException.class)
    protected ResponseEntity<Object> handleLoginFailure(AuthenticationException ex) {
        // nur die Klasse: die Meldung kann den Nutzernamen enthalten
        LOG.debug("Login failed: {}", ex.getClass().getSimpleName());
        return ResponseEntity.status(HttpStatus.FORBIDDEN).build();
    }

    @ExceptionHandler(value = {
            NotOwnerOfGroupException.class,
            MemberAlreadyExistsException.class,
            NotMemberOfGroupException.class,
            NotOwnerOrMemberOfGroupException.class,
            NotOwnerOfCartException.class,
            NotPartyOfSettlementException.class,
            ReceiverChangeNotAllowedException.class
    })
    protected ResponseEntity<Object> handleForbidden(Exception ex, WebRequest request) {
        return buildResponse(ex, HttpStatus.FORBIDDEN, request);
    }

    /**
     * Login-Rate-Limit (DIV-64): 429 mit Retry-After (Sekunden); Body wie alle Fehler je nach X-Error-Format
     * ({@code TOO_MANY_LOGIN_ATTEMPTS} über {@link ApiErrorInfo}) bzw. der feste Text. Nennt nicht, welches Limit
     * gegriffen hat. Das Frontend erkennt den Fall am Status.
     */
    @ExceptionHandler(TooManyLoginAttemptsException.class)
    protected ResponseEntity<Object> handleTooManyLoginAttempts(TooManyLoginAttemptsException ex, WebRequest request) {
        return tooManyRequests(ex, ex.getRetryAfterSeconds(), request);
    }

    /**
     * Passwort-Reset (DIV-121): Code nach zu vielen Fehlversuchen gesperrt oder Reset-Rate-Limit überschritten – 429 mit
     * Retry-After wie beim Login ({@code TOO_MANY_PASSWORD_RESET_ATTEMPTS} bzw. fester Text).
     */
    @ExceptionHandler(TooManyPasswordResetAttemptsException.class)
    protected ResponseEntity<Object> handleTooManyPasswordResetAttempts(TooManyPasswordResetAttemptsException ex, WebRequest request) {
        return tooManyRequests(ex, ex.getRetryAfterSeconds(), request);
    }

    /**
     * Vorschau/Beitritt per Einladungscode (DIV-125): Rate-Limit überschritten – 429 mit Retry-After
     * ({@code TOO_MANY_INVITATION_ATTEMPTS} bzw. fester Text).
     */
    @ExceptionHandler(TooManyGroupInvitationAttemptsException.class)
    protected ResponseEntity<Object> handleTooManyGroupInvitationAttempts(TooManyGroupInvitationAttemptsException ex, WebRequest request) {
        return tooManyRequests(ex, ex.getRetryAfterSeconds(), request);
    }

    private ResponseEntity<Object> tooManyRequests(Exception ex, long retryAfterSeconds, WebRequest request) {
        var response = buildResponse(ex, HttpStatus.TOO_MANY_REQUESTS, request);
        return ResponseEntity.status(response.getStatusCode())
                .headers(response.getHeaders())
                .header(HttpHeaders.RETRY_AFTER, String.valueOf(retryAfterSeconds))
                .body(response.getBody());
    }

    /** Gültige Anfrage, die dem Zustand der Ressource widerspricht (DIV-74: Settlement-Cart über normalen Endpoint). */
    @ExceptionHandler(value = {
            SettlementCartNotEditableException.class,
            CurrencyChangeConfirmationRequiredException.class,
            InvitationSettingsConflictException.class,
            InvitationStartInvalidException.class,
            InvitationStartConfirmationRequiredException.class
    })
    protected ResponseEntity<Object> handleConflict(Exception ex, WebRequest request) {
        return buildResponse(ex, HttpStatus.CONFLICT, request);
    }

    /** Ressource gab es, sie ist aber nicht mehr nutzbar (DIV-125: abgelaufene oder widerrufene Einladung). */
    @ExceptionHandler(value = {
            GroupInvitationExpiredException.class
    })
    protected ResponseEntity<Object> handleGone(Exception ex, WebRequest request) {
        return buildResponse(ex, HttpStatus.GONE, request);
    }

    /** Name of the unique constraint on user_details.email (Liquibase changeset 20261015120000-1). */
    static final String UNIQUE_USER_EMAIL_CONSTRAINT = "uk_user_details_email";

    // Concurrent registrations/e-mail changes can pass verifyEmailNotExists and only fail at the unique
    // constraint. Other integrity violations keep the default handling (500).
    @ExceptionHandler(DataIntegrityViolationException.class)
    protected ResponseEntity<Object> handleDataIntegrityViolation(DataIntegrityViolationException ex, WebRequest request) {
        if (ex.getCause() instanceof ConstraintViolationException cve
                && UNIQUE_USER_EMAIL_CONSTRAINT.equalsIgnoreCase(cve.getConstraintName())) {
            return buildResponse(new UserAlreadyExistException("User with email already exists"), HttpStatus.BAD_REQUEST, request);
        }
        throw ex;
    }

    private ResponseEntity<Object> buildResponse(Exception ex, HttpStatus status, WebRequest request) {
        LOG.debug("Exception Message: " + ex.getMessage(), ex);
        if (request == null || !ERROR_FORMAT_JSON.equalsIgnoreCase(request.getHeader(ERROR_FORMAT_HEADER))) {
            // Legacy-Format unverändert (Text, Content-Type per Content-Negotiation wie bisher)
            return new ResponseEntity<>(ex.getMessage(), status);
        }
        var body = ex instanceof ApiErrorInfo info
                ? new ApiErrorDto(info.getErrorCode(), ex.getMessage(), info.getErrorDetails())
                : new ApiErrorDto(ERROR_CODES.get(ex.getClass()), ex.getMessage(), Map.of());
        return ResponseEntity.status(status).contentType(MediaType.APPLICATION_JSON).body(body);
    }
}
