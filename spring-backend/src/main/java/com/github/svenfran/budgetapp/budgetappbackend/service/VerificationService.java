package com.github.svenfran.budgetapp.budgetappbackend.service;

import com.github.svenfran.budgetapp.budgetappbackend.constants.UserEnum;
import com.github.svenfran.budgetapp.budgetappbackend.dto.AddEditShoppingItemDto;
import com.github.svenfran.budgetapp.budgetappbackend.dto.SettlementPaymentDto;
import com.github.svenfran.budgetapp.budgetappbackend.entity.*;
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.*;
import com.github.svenfran.budgetapp.budgetappbackend.helper.EmailUtils;
import com.github.svenfran.budgetapp.budgetappbackend.repository.UserRepository;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.validation.BindingResult;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.regex.Pattern;

import static com.github.svenfran.budgetapp.budgetappbackend.helper.DateUtils.toLocalDate;

@Service
public class VerificationService {

    static final int MIN_PASSWORD_LENGTH = 6;

    /**
     * Leerraum wie {@code \s} in JavaScript (ECMAScript WhiteSpace + LineTerminator), nicht wie Javas {@code \s}
     * (nur Leerzeichen, Tab, Zeilenumbrüche, Vertical Tab, Form Feed): zusätzlich u. a. U+00A0, U+FEFF und die
     * Unicode-Leerzeichen (Zs). Javas {@code UNICODE_CHARACTER_CLASS} ist nicht identisch (ohne U+FEFF), daher die
     * explizite Klasse. Die Escapes sind doppelt, damit erst der Regex-Parser sie auswertet.
     */
    private static final Pattern WHITESPACE = Pattern.compile(
            "[\\t\\n\\x0B\\f\\r \\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000\\uFEFF]");

    private final PasswordEncoder passwordEncoder;

    private final UserRepository userRepository;

    public VerificationService(PasswordEncoder passwordEncoder, UserRepository userRepository) {
        this.passwordEncoder = passwordEncoder;
        this.userRepository = userRepository;
    }

    public void verifyIsAuthenticatedUser(User user, User authUser) throws UserIsNotAuthenticatedUser {
        if (!user.equals(authUser)) {
            throw new UserIsNotAuthenticatedUser("User to edit or delete is not authenticated user");
        }
    }

    public void verifyIsCorrectPassword(User user, String password) throws WrongPasswordException {
        if (!passwordEncoder.matches(password, user.getPassword())) {
            throw new WrongPasswordException("Incorrect password");
        }
    }

    public void verifyEmailNotExists(String email) throws UserAlreadyExistException {
        if (emailExists(email)) {
            throw new UserAlreadyExistException(String.format("User with email %s already exists", email));
        }
    }

    // only errors of the given e-mail field count: other constraints of the DTO (e.g. deviceId) have their own checks
    public void verifyEmailIsValid(BindingResult bindingResult, String emailField) throws InvalidEmailException {
        if (bindingResult.hasFieldErrors(emailField)) {
            throw new InvalidEmailException("Invalid Email");
        }
    }

    /**
     * Passwortregel für neue Passwörter (DIV-121): mindestens {@value #MIN_PASSWORD_LENGTH} Zeichen und kein Leerraum –
     * dieselbe Regel wie die Formulare der App ({@code Validators.minLength(6)}, {@code pattern(/^\S*$/)}). Länge in
     * UTF-16-Einheiten wie JavaScripts {@code length}. Bestehende Passwörter prüft der Login nicht.
     */
    public void verifyNewPasswordIsValid(String password) throws InvalidPasswordException {
        if (password == null || password.length() < MIN_PASSWORD_LENGTH || WHITESPACE.matcher(password).find()) {
            throw new InvalidPasswordException("Invalid password");
        }
    }

    public void verifyDeviceIdIsPresent(BindingResult bindingResult) throws MissingDeviceIdException {
        if (bindingResult.hasFieldErrors("deviceId")) {
            throw new MissingDeviceIdException("DeviceId is required");
        }
    }

    /**
     * Anzeigenamen sind nicht eindeutig (DIV-124), Nutzer werden nur über ihre ID identifiziert. Abgelehnt werden
     * leere Namen und Namen mit den Markern „DELETED“/„REMOVED“: gelöschte Nutzer werden am Namen „DELETED“ erkannt
     * (u. a. {@code AuthSessionService}), ein so registrierter Nutzer wäre sonst sofort unbenutzbar.
     */
    public void verifyUserNameIsAllowed(String userName) throws UserNameNotAllowedException {
        if (userName == null || userName.isBlank()
                || userName.contains(UserEnum.USER_DELETED.getName()) || userName.contains(UserEnum.USER_REMOVED.getName())) {
            throw new UserNameNotAllowedException("User name is not allowed");
        }
    }

    public void verifyIsPartOfGroup(User user, Group group) throws NotOwnerOrMemberOfGroupException {
        if (!isPartOfGroup(user, group)) {
            throw notOwnerOrMember(user);
        }
    }

    /** Aktuell Owner oder Mitglied der Gruppe (dieselbe Definition wie {@link #verifyIsPartOfGroup}). */
    public boolean isPartOfGroup(User user, Group group) {
        return group.getOwner().equals(user) || group.getMembers().contains(user);
    }

    /**
     * Ehemalige Partei einer Ausgleichszahlung (DIV-109): Sie muss in der Mitgliedschaftshistorie der Gruppe stehen
     * ({@code gmh} = ihre Historie in dieser Gruppe), sonst wie ein Nicht-Mitglied 403.
     */
    public void verifyHasMembershipHistory(User user, List<GroupMembershipHistory> gmh) throws NotOwnerOrMemberOfGroupException {
        if (gmh.isEmpty()) {
            throw notOwnerOrMember(user);
        }
    }

    private static NotOwnerOrMemberOfGroupException notOwnerOrMember(User user) {
        return new NotOwnerOrMemberOfGroupException("User with ID " + user.getId() + " is either a member nor the owner of the group");
    }

    public void verifyIsOwnerOfCart(User user, Cart cart) throws NotOwnerOfCartException {
        if (!cart.getUser().equals(user)) {
            throw new NotOwnerOfCartException("User with ID " + user.getId() + " is not the owner of the cart");
        }
    }

    /**
     * Die Gruppe eines Einkaufs ist fest (DIV-48): Ein Update muss die groupId des Einkaufs mitsenden. Eine fehlende oder
     * abweichende groupId wird abgelehnt, statt den Einkauf in eine andere Gruppe zu verschieben.
     */
    public void verifyCartGroupUnchanged(Cart cart, Long requestedGroupId) throws CartGroupChangeNotAllowedException {
        var cartGroupId = cart.getGroup().getId();
        if (!Objects.equals(cartGroupId, requestedGroupId)) {
            throw new CartGroupChangeNotAllowedException("Cart with Id " + cart.getId() + " belongs to group with Id "
                    + cartGroupId + " and cannot be moved to group with Id " + requestedGroupId);
        }
    }

    public void verifyCategoryIsPartOfGroup(Category category, Group group) throws CategoryBelongsNotToGroupException {
        if (!group.getId().equals(category.getGroup().getId())) {
            throw new CategoryBelongsNotToGroupException("Category with Id " + category.getId() + " does not belong to group with Id " + group.getId());
        }
    }

    public void verifyCategoryNotInUse(Category category) throws CategoryIsUsedByCartException {
        if (!category.getCarts().isEmpty()) {
            throw new CategoryIsUsedByCartException("Category with Id " + category.getId() + " is used by carts");
        }
    }

    public void verifyIsGroupOwner(User user, Group group) throws NotOwnerOfGroupException {
        if (!group.getOwner().equals(user)) {
            throw new NotOwnerOfGroupException("User with Id " + user.getId() + " is not the owner of the Group");
        }
    }

    /**
     * Neuer Owner muss aktuelles Mitglied der Gruppe sein (DIV-52, umgesetzt mit DIV-125). Vergleich per ID; ein
     * ehemaliges Mitglied, ein Fremder oder der bisherige Owner selbst werden abgelehnt (403 {@code NOT_GROUP_MEMBER}).
     */
    public void verifyIsCurrentGroupMember(User user, Group group) throws NotMemberOfGroupException {
        if (group.getMembers().stream().noneMatch(member -> member.getId().equals(user.getId()))) {
            throw new NotMemberOfGroupException("User with Id " + user.getId() + " is not a member of the Group");
        }
    }

    /**
     * Zu entfernender Nutzer muss ein aktuelles Mitglied und darf nicht der Owner sein (403 {@code NOT_GROUP_MEMBER}).
     * DIV-53: Der Owner kann die Gruppe nicht verlassen, er muss vorher übergeben oder die Gruppe löschen; geprüft wird er
     * zuerst, damit er auch abgelehnt wird, wenn er (Altdaten) zusätzlich in {@code members} steht. DIV-55: Ein
     * Außenstehender oder ehemaliges Mitglied hat keine offene Mitgliedschaft, die beendet werden könnte. Vergleich per ID.
     */
    public void verifyIsRemovableMember(User removedMember, Group group) throws NotMemberOfGroupException {
        if (group.getOwner().getId().equals(removedMember.getId())) {
            throw new NotMemberOfGroupException("User with Id " + removedMember.getId() + " is the owner and cannot be removed from the Group");
        }
        verifyIsCurrentGroupMember(removedMember, group);
    }

    /**
     * Zu entfernender Nutzer muss eine offene Historienzeile haben, die beendet werden kann (DIV-53, Phase 4; 403
     * {@code NOT_GROUP_MEMBER}). Deckt Restfälle nach {@link #verifyIsRemovableMember} ab: inkonsistenter Bestand (in
     * {@code members}, aber ohne offene Zeile) und eine gleichzeitige Entfernung, deren Commit vor dem Lesen von
     * {@code openRows} lag. Ohne diese Prüfung lief die Entfernung in eine NullPointerException.
     *
     * @param openRows die offenen Historienzeilen der Gruppe ({@code findByGroupIdAndMembershipEndIsNull})
     */
    public void verifyHasOpenMembership(User removedMember, List<GroupMembershipHistory> openRows) throws NotMemberOfGroupException {
        if (openRows.stream().noneMatch(row -> removedMember.getId().equals(row.getUserId()))) {
            throw new NotMemberOfGroupException("User with Id " + removedMember.getId() + " has no open membership in the Group");
        }
    }

    public void verifyIsOwnerOrMemberToRemove(User user, User removedMember, Group group) throws NotOwnerOfGroupException {
        if (!(user.equals(group.getOwner()) || user.equals(removedMember))) {
            throw new NotOwnerOfGroupException("User with Id " + user.getId() + " not allowed to remove other members from the group");
        }
    }

    public void verifyShoppingListIsPartOfGroup(ShoppingList shoppingList, Group group) throws ShoppingListDoesNotBelongToGroupException {
        if (!shoppingList.getGroup().equals(group)) {
            throw new ShoppingListDoesNotBelongToGroupException("Shoppinglist with Id " + shoppingList.getId() + " does not belong to group with Id " + group.getId());
        }
    }

    public void verifyShoppingItemIsPartOfShoppingList(ShoppingList shoppingList, ShoppingItem shoppingItem) throws ShoppingItemDoesNotBelongToShoppingListException {
        if (!shoppingList.getId().equals(shoppingItem.getShoppingList().getId())) {
            throw new ShoppingItemDoesNotBelongToShoppingListException("Shoppingitem with Id " + shoppingItem.getId() + " does not belong to shopping list with Id " + shoppingList.getId());
        }
    }

    public void verifyAllShoppingItemsBelongToSameShoppingListAndGroup(List<AddEditShoppingItemDto> shoppingItems) {
        if (shoppingItems.stream()
                .map(shoppingItem -> Map.entry(shoppingItem.getGroupId(), shoppingItem.getShoppingListId()))
                .distinct()
                .count() > 1) {
            throw new IllegalArgumentException("One of the shopping items does not belong to the shopping list or group ");
        }
    }

    /**
     * @param userId die Partei, deren Mitgliedschaftshistorie {@code gmh} ist; wird bei einem Datum außerhalb der
     *               Mitgliedschaft als {@code details.userId} gemeldet (DIV-108)
     */
    public void verifyDatePurchasedWithinMembershipPeriod(List<GroupMembershipHistory> gmh, LocalDate datePurchased, Long userId) throws DatePurchasedNotWithinMembershipPeriodException {
        // DIV-81: fehlendes Kaufdatum → 400 statt NPE/500. Eigene Meldung ohne 'not within membership period' (M1).
        if (datePurchased == null) {
            throw DatePurchasedNotWithinMembershipPeriodException.required();
        }
        for (var timePeriod : gmh) {
            var startDate = toLocalDate(timePeriod.getMembershipStart());
            var endDate = timePeriod.getMembershipEnd() != null ? toLocalDate(timePeriod.getMembershipEnd()) : null;

            var isAfterStart = !datePurchased.isBefore(startDate);
            var isBeforeEnd = (endDate == null) || !datePurchased.isAfter(endDate);

            if (isAfterStart && isBeforeEnd) {
                return;
            }
        }
        throw DatePurchasedNotWithinMembershipPeriodException.notWithinMembership(userId);
    }

    /**
     * Kaufdatum von Ausgaben und Ausgleichszahlungen höchstens am heutigen Tag (DIV-136). {@code today} ist
     * {@code LocalDate.now(clock)} des Aufrufers, also der UTC-Tag (JVM in UTC). {@code null} wird ignoriert: ein
     * fehlendes Datum melden die Mitgliedschafts- bzw. Strukturprüfungen wie bisher.
     */
    public void verifyDatePurchasedNotInFuture(LocalDate datePurchased, LocalDate today)
            throws DatePurchasedNotWithinMembershipPeriodException {
        if (datePurchased != null && datePurchased.isAfter(today)) {
            throw DatePurchasedNotWithinMembershipPeriodException.inFuture();
        }
    }

    /**
     * Datum einer Ausgleichszahlung mit einer ehemaligen Partei (DIV-109, R3): frühestens am Beginn ihrer ersten
     * Mitgliedschaft in der Gruppe, ohne Ende (auch nach dem Austritt und in Lücken zwischen Mitgliedschaften).
     *
     * @param userId die ehemalige Partei; bei einem Datum vor dem ersten Beginn als {@code details.userId} gemeldet
     */
    public void verifyDateOnOrAfterFirstMembershipStart(List<GroupMembershipHistory> gmh, LocalDate datePurchased, Long userId)
            throws DatePurchasedNotWithinMembershipPeriodException {
        if (datePurchased == null) {
            throw DatePurchasedNotWithinMembershipPeriodException.required();
        }
        var onOrAfterAnyStart = gmh.stream()
                .anyMatch(timePeriod -> !datePurchased.isBefore(toLocalDate(timePeriod.getMembershipStart())));
        if (!onOrAfterAnyStart) {
            throw DatePurchasedNotWithinMembershipPeriodException.notWithinMembership(userId);
        }
    }

    /**
     * Request-Struktur beim Anlegen einer Ausgleichszahlung (DIV-74). Wird vor jedem Loader aufgerufen, der eine Id aus
     * dem Request verwendet, damit fehlende Felder als 400 statt als NPE/500 enden.
     */
    public void verifyValidSettlementPaymentForCreate(SettlementPaymentDto dto) throws InvalidSettlementPaymentException {
        if (dto == null) throw new InvalidSettlementPaymentException("Settlement payment is required");
        requireSettlementField(dto.getGroupId(), "groupId");
        requireSettlementField(dto.getMember(), "member");
        requireSettlementField(dto.getMember().getId(), "member.id");
        if (dto.getPayer() != null) {
            requireSettlementField(dto.getPayer().getId(), "payer.id");
        }
        requireSettlementField(dto.getDatePurchased(), "datePurchased");
        verifyValidSettlementAmount(dto.getAmount());
    }

    /** Anlegen einer Ausgleichszahlung nur, wenn der angemeldete Nutzer Zahler oder Empfänger ist (DIV-74). */
    public void verifyIsPartyOfPayment(User user, User payer, User receiver) throws NotPartyOfSettlementException {
        if (!(user.getId().equals(payer.getId()) || user.getId().equals(receiver.getId()))) {
            throw new NotPartyOfSettlementException("User with ID " + user.getId()
                    + " is neither payer nor receiver of the settlement payment");
        }
    }

    /**
     * Request-Struktur beim Bearbeiten einer Ausgleichszahlung (DIV-74): id, Empfänger, Betrag, Datum. groupId wird nicht
     * geprüft, maßgeblich ist die Gruppe des Settlements. Vor jedem Loader aufrufen.
     */
    public void verifyValidSettlementPaymentForUpdate(SettlementPaymentDto dto) throws InvalidSettlementPaymentException {
        if (dto == null) throw new InvalidSettlementPaymentException("Settlement payment is required");
        requireSettlementField(dto.getId(), "id");
        requireSettlementField(dto.getMember(), "member");
        requireSettlementField(dto.getMember().getId(), "member.id");
        requireSettlementField(dto.getDatePurchased(), "datePurchased");
        verifyValidSettlementAmount(dto.getAmount());
    }

    /** Den Empfänger darf nur der Zahler ändern, sonst könnte sich der Empfänger selbst herausnehmen (DIV-74). */
    public void verifyMayChangeReceiver(User user, Settlement settlement, User newReceiver) throws ReceiverChangeNotAllowedException {
        if (!newReceiver.getId().equals(settlement.getReceiver().getId()) && !user.getId().equals(settlement.getPayer().getId())) {
            throw new ReceiverChangeNotAllowedException("Only the payer may change the receiver of settlement " + settlement.getId());
        }
    }

    /** Betrag einer Ausgleichszahlung: Pflicht, größer als 0 und höchstens zwei Nachkommastellen (Cent). */
    public void verifyValidSettlementAmount(Double amount) throws InvalidSettlementPaymentException {
        requireSettlementField(amount, "amount");
        if (amount.isNaN() || amount.isInfinite() || amount <= 0
                || BigDecimal.valueOf(amount).stripTrailingZeros().scale() > 2) {
            throw new InvalidSettlementPaymentException("Settlement amount must be greater than 0 with at most 2 decimal places");
        }
    }

    /**
     * Ein Währungswechsel einer Gruppe mit Buchungen braucht die ausdrückliche Bestätigung (DIV-77). Nur aufrufen, wenn
     * sich die Währung tatsächlich ändert.
     */
    public void verifyCurrencyChangeConfirmed(boolean hasBookings, Boolean confirmed) throws CurrencyChangeConfirmationRequiredException {
        if (hasBookings && !Boolean.TRUE.equals(confirmed)) {
            throw new CurrencyChangeConfirmationRequiredException(
                    "Changing the currency of a group with bookings requires confirmation");
        }
    }

    /**
     * Gruppenbeginn beim Anlegen (DIV-132): höchstens der heutige UTC-Tag, beliebig weit zurück. {@code null} (nicht
     * gesendet) ist zulässig, dann gilt heute.
     */
    public void verifyGroupStartDateNotInFuture(LocalDate requested, LocalDate today) throws InvalidGroupStartDateException {
        if (requested != null && requested.isAfter(today)) {
            throw new InvalidGroupStartDateException("Group start date must not be in the future");
        }
    }

    /**
     * Cart-Betrag mit höchstens zwei Nachkommastellen (DIV-77, gleiche Prüfung wie {@link #verifyValidSettlementAmount}).
     * {@code null} und Vorzeichen verhalten sich wie bisher (keine Pflicht hier, negative Beträge erlaubt). Das Frontend
     * rundet vor dem Senden; abgelehnt wird, was ungerundet ankommt (alte Clients, direkte API-Aufrufe).
     */
    public void verifyCartAmountHasAtMostTwoDecimals(Double amount) throws InvalidAmountException {
        if (amount == null || amount.isNaN() || amount.isInfinite()) return;
        if (BigDecimal.valueOf(amount).stripTrailingZeros().scale() > 2) {
            throw new InvalidAmountException("Amount must have at most 2 decimal places");
        }
    }

    public void verifyPayerIsNotReceiver(User payer, User receiver) throws InvalidSettlementPaymentException {
        if (payer.getId().equals(receiver.getId())) {
            throw new InvalidSettlementPaymentException("Payer and receiver of a settlement payment must differ");
        }
    }

    /** Settlement-Carts ändern sich nur über die Settlement-Endpunkte (DIV-74). */
    public void verifyCartIsNotSettlement(Cart cart) throws SettlementCartNotEditableException {
        if (cart.getSettlement() != null) {
            throw new SettlementCartNotEditableException("Cart with Id " + cart.getId()
                    + " belongs to a settlement payment and can only be changed via the settlement endpoints");
        }
    }

    /** Die Settlement-Kategorie ist für normale Einkäufe gesperrt (DIV-74). */
    public void verifyCategoryIsNotSettlement(Category category) throws SettlementCategoryNotAllowedException {
        if (category.isSettlement()) {
            throw new SettlementCategoryNotAllowedException("The settlement category with Id " + category.getId()
                    + " cannot be used for regular carts");
        }
    }

    /** Ändern und Löschen einer Ausgleichszahlung dürfen nur Zahler und Empfänger (DIV-74). */
    public void verifyIsPartyOfSettlement(User user, Settlement settlement) throws NotPartyOfSettlementException {
        if (!(user.getId().equals(settlement.getPayer().getId()) || user.getId().equals(settlement.getReceiver().getId()))) {
            throw new NotPartyOfSettlementException("User with ID " + user.getId()
                    + " is neither payer nor receiver of settlement " + settlement.getId());
        }
    }

    private static void requireSettlementField(Object value, String field) throws InvalidSettlementPaymentException {
        if (value == null) {
            throw new InvalidSettlementPaymentException("Settlement payment field '" + field + "' is required");
        }
    }

    private boolean emailExists(String email) {
        return userRepository.findByEmail(EmailUtils.normalize(email)).isPresent();
    }

}
