package com.github.svenfran.budgetapp.budgetappbackend.service

import com.github.svenfran.budgetapp.budgetappbackend.constants.ApiErrorCode
import com.github.svenfran.budgetapp.budgetappbackend.dto.AddEditShoppingItemDto
import com.github.svenfran.budgetapp.budgetappbackend.dto.AuthenticationRequest
import com.github.svenfran.budgetapp.budgetappbackend.dto.SettlementPaymentDto
import com.github.svenfran.budgetapp.budgetappbackend.dto.UserDto
import com.github.svenfran.budgetapp.budgetappbackend.entity.*
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.*
import com.github.svenfran.budgetapp.budgetappbackend.helper.DateUtils
import com.github.svenfran.budgetapp.budgetappbackend.repository.UserRepository
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.TestData
import org.springframework.security.crypto.password.PasswordEncoder
import org.springframework.validation.BeanPropertyBindingResult
import org.springframework.validation.BindingResult
import spock.lang.Specification

import java.time.LocalDate

class VerificationServiceSpec extends Specification {

    static final LocalDate BEGINN = LocalDate.of(2025, 6, 5)
    static final LocalDate ENDE = LocalDate.of(2025, 6, 10)

    def userRepository = Mock(UserRepository)
    def passwordEncoder = Mock(PasswordEncoder)
    def service = new VerificationService(passwordEncoder, userRepository)

    def "Neues Passwort #fall wird abgelehnt (Passwortregel wie in der App, DIV-121)"() {
        when:
        service.verifyNewPasswordIsValid(passwort)

        then:
        def e = thrown(InvalidPasswordException)
        e.message == 'Invalid password'

        where:
        fall                                     | passwort
        'null'                                   | null
        'leer'                                   | ''
        'mit 5 Zeichen'                          | 'abcde'
        'mit Leerzeichen'                        | 'abc def'
        'mit Leerzeichen am Ende'                | 'abcdef '
        'mit Tab'                                | 'abc\tdef'
        'mit Zeilenumbruch'                      | 'abc\ndef'
        'mit Vertical Tab'                       | 'abc\u000Bdef'
        'mit geschütztem Leerzeichen U+00A0'     | 'abc def'
        'mit BOM/ZWNBSP U+FEFF'                  | 'abc﻿def'
        'mit Geviert-Leerzeichen U+2003'         | 'abc def'
        'mit ideografischem Leerzeichen U+3000'  | 'abc　def'
        'mit Zeilentrenner U+2028'               | 'abc def'
    }

    def "Neues Passwort #fall ist gültig"() {
        when:
        service.verifyNewPasswordIsValid(passwort)

        then:
        noExceptionThrown()

        where:
        fall                                                | passwort
        'mit genau 6 Zeichen'                               | 'abcdef'
        'mit Umlaut und Sonderzeichen'                      | 'äöü€!#'
        'mit Zero Width Space U+200B (in JS kein \\s)'      | 'abc​def'
    }

    def "Anderer Nutzer gilt nicht als angemeldeter Nutzer"() {
        given:
        def user = TestData.user(name: "User")
        def authUser = TestData.user(name: "AuthUser")

        when:
        service.verifyIsAuthenticatedUser(user, authUser)

        then:
        thrown(UserIsNotAuthenticatedUser)
    }

    def "Derselbe Nutzer gilt als angemeldeter Nutzer"() {
        given:
        def user = TestData.user(name: "User")

        when:
        service.verifyIsAuthenticatedUser(user, user)

        then:
        noExceptionThrown()
    }

    def "Falsches Passwort wird abgelehnt"() {
        given:
        def user = new User(password: "encoded")
        passwordEncoder.matches("wrong", "encoded") >> false

        when:
        service.verifyIsCorrectPassword(user, "wrong")

        then:
        thrown(WrongPasswordException)
    }

    def "Richtiges Passwort wird akzeptiert"() {
        given:
        def user = new User(password: "encoded")
        passwordEncoder.matches("secret", "encoded") >> true

        when:
        service.verifyIsCorrectPassword(user, "secret")

        then:
        noExceptionThrown()
    }

    def "Bereits vergebene E-Mail wird abgelehnt"() {
        given:
        userRepository.findByEmail("test@mail.com") >> Optional.of(new User())

        when:
        service.verifyEmailNotExists("test@mail.com")

        then:
        thrown(UserAlreadyExistException)
    }

    def "Noch freie E-Mail wird akzeptiert"() {
        given:
        userRepository.findByEmail("test@mail.com") >> Optional.empty()

        when:
        service.verifyEmailNotExists("test@mail.com")

        then:
        noExceptionThrown()
    }

    def "Validierungsfehler am E-Mail-Feld #feld wird als ungültige E-Mail abgelehnt"() {
        given:
        def bindingResult = bindingResultMitFehlerAn(dto, feld)

        when:
        service.verifyEmailIsValid(bindingResult, feld)

        then:
        thrown(InvalidEmailException)

        where:
        feld        | dto
        "email"     | new AuthenticationRequest()
        "userEmail" | new UserDto()
    }

    def "Validierungsfehler nur an der DeviceId gilt nicht als ungültige E-Mail"() {
        given:
        def bindingResult = bindingResultMitFehlerAn(new AuthenticationRequest(), "deviceId")

        when:
        service.verifyEmailIsValid(bindingResult, "email")

        then:
        noExceptionThrown()
    }

    def "Fehlende DeviceId wird abgelehnt"() {
        given:
        def bindingResult = bindingResultMitFehlerAn(new AuthenticationRequest(), "deviceId")

        when:
        service.verifyDeviceIdIsPresent(bindingResult)

        then:
        thrown(MissingDeviceIdException)
    }

    def "Validierungsfehler nur an der E-Mail gilt nicht als fehlende DeviceId"() {
        given:
        def bindingResult = bindingResultMitFehlerAn(new AuthenticationRequest(), "email")

        when:
        service.verifyDeviceIdIsPresent(bindingResult)

        then:
        noExceptionThrown()
    }

    def "Nutzername #userName mit reserviertem Begriff wird abgelehnt"() {
        when:
        service.verifyUserNameIsAllowed(userName)

        then:
        thrown(exception)

        where:
        userName            | exception
        "test_REMOVED_user" | UserNameNotAllowedException
        "test_DELETED_user" | UserNameNotAllowedException
    }

    def "Leerer Nutzername (#fall) wird abgelehnt (DIV-124)"() {
        when:
        service.verifyUserNameIsAllowed(userName)

        then:
        thrown(UserNameNotAllowedException)

        where:
        fall              | userName
        'null'            | null
        'leer'            | ''
        'nur Leerzeichen' | '   '
    }

    def "Normaler Nutzername ist erlaubt, auch wenn ihn andere schon tragen (DIV-124)"() {
        when: 'keine Abfrage im Repository: Namen sind nicht eindeutig'
        service.verifyUserNameIsAllowed('john')

        then:
        noExceptionThrown()
        0 * userRepository._
    }

    def "Nutzer, der weder Owner noch Mitglied ist, gehört nicht zur Gruppe"() {
        given:
        def user = TestData.user()
        def notOwner = TestData.user(name: "NotOwner")
        def group = TestData.group(owner: notOwner)

        when:
        service.verifyIsPartOfGroup(user, group)

        then:
        thrown(NotOwnerOrMemberOfGroupException)
    }

    def "Owner gehört zur Gruppe"() {
        given:
        def user = TestData.user()
        def group = TestData.group(owner: user)

        when:
        service.verifyIsPartOfGroup(user, group)

        then:
        noExceptionThrown()
    }

    def "Neuer Owner muss aktuelles Mitglied sein: #wer wird #ergebnis (DIV-52)"() {
        given:
        def owner = TestData.user(id: 1L)
        def mitglied = TestData.user(id: 2L)
        def fremd = TestData.user(id: 3L)
        def group = TestData.group(owner: owner, members: [mitglied] as Set)
        def kandidat = [Mitglied: TestData.user(id: 2L), Fremder: fremd, Owner: owner][wer]

        when:
        def fehler = null
        try {
            service.verifyIsCurrentGroupMember(kandidat, group)
        } catch (NotMemberOfGroupException e) {
            fehler = e.message
        }

        then:
        (fehler == null) == (ergebnis == 'akzeptiert')

        where: 'Mitglied als andere Instanz mit gleicher ID: Vergleich per ID, nicht per Objektidentität'
        wer        || ergebnis
        'Mitglied' || 'akzeptiert'
        'Fremder'  || 'abgelehnt'
        'Owner'    || 'abgelehnt'
    }

    def "Mitglied gehört zur Gruppe"() {
        given:
        def user = TestData.user()
        def group = TestData.group(owner: TestData.user(), members: [user] as Set)

        when:
        service.verifyIsPartOfGroup(user, group)

        then:
        noExceptionThrown()
    }

    def "Anderer Nutzer ist nicht Eigentümer des Einkaufs"() {
        given:
        def user = TestData.user()
        def notOwner = TestData.user(name: "NotOwner")
        def cart = new Cart(user: notOwner)

        when:
        service.verifyIsOwnerOfCart(user, cart)

        then:
        thrown(NotOwnerOfCartException)
    }

    def "Update mit der groupId des Einkaufs ist erlaubt (DIV-48)"() {
        given:
        def cart = new Cart(id: 5, group: new Group(id: 1))

        when:
        service.verifyCartGroupUnchanged(cart, 1L)

        then:
        noExceptionThrown()
    }

    def "Update mit #fall groupId wird abgelehnt (DIV-48)"() {
        given:
        def cart = new Cart(id: 5, group: new Group(id: 1))

        when:
        service.verifyCartGroupUnchanged(cart, groupId)

        then:
        def e = thrown(CartGroupChangeNotAllowedException)
        e.message == "Cart with Id 5 belongs to group with Id 1 and cannot be moved to group with Id ${groupId}"

        where:
        fall           | groupId
        'abweichender' | 2L
        'fehlender'    | null
    }

    def "Kategorie einer anderen Gruppe wird abgelehnt"() {
        given:
        def group = new Group(id: 1)
        def category = new Category(id: 2, group: new Group(id: 3))

        when:
        service.verifyCategoryIsPartOfGroup(category, group)

        then:
        thrown(CategoryBelongsNotToGroupException)
    }

    def "Kategorie mit Einkäufen gilt als in Benutzung"() {
        given:
        def category = new Category(id: 1, carts: [new Cart()])

        when:
        service.verifyCategoryNotInUse(category)

        then:
        thrown(CategoryIsUsedByCartException)
    }

    def "Nutzer, der nicht Owner ist, wird als Gruppen-Owner abgelehnt"() {
        given:
        def user = new User(id: 1)
        def group = new Group(owner: new User(id: 2))

        when:
        service.verifyIsGroupOwner(user, group)

        then:
        thrown(NotOwnerOfGroupException)
    }

    def "Unbeteiligter Nutzer darf kein Mitglied aus der Gruppe entfernen"() {
        given:
        def user = new User(id: 1)
        def removed = new User(id: 2)
        def group = new Group(owner: new User(id: 3))

        when:
        service.verifyIsOwnerOrMemberToRemove(user, removed, group)

        then:
        thrown(NotOwnerOfGroupException)
    }

    def "Zu entfernender Nutzer: #wer wird #ergebnis (DIV-53, DIV-55)"() {
        given:
        def owner = TestData.user(id: 1L)
        def mitglied = TestData.user(id: 2L)
        def fremd = TestData.user(id: 3L)
        def mitglieder = (wer == 'Owner, der auch in members steht' ? [mitglied, owner] : [mitglied]) as Set
        def group = TestData.group(owner: owner, members: mitglieder)
        def kandidat = [Mitglied: TestData.user(id: 2L), Fremder: fremd, Owner: owner,
                        'Owner, der auch in members steht': TestData.user(id: 1L)][wer]

        when:
        def fehler = null
        try {
            service.verifyIsRemovableMember(kandidat, group)
        } catch (NotMemberOfGroupException e) {
            fehler = e.message
        }

        then:
        fehler == meldung

        where: 'Vergleich per ID, nicht per Objektidentität; der Owner wird auch abgelehnt, wenn er (Altdaten) in members steht'
        wer                                || ergebnis     | meldung
        'Mitglied'                         || 'akzeptiert' | null
        'Fremder'                          || 'abgelehnt'  | 'User with Id 3 is not a member of the Group'
        'Owner'                            || 'abgelehnt'  | 'User with Id 1 is the owner and cannot be removed from the Group'
        'Owner, der auch in members steht' || 'abgelehnt'  | 'User with Id 1 is the owner and cannot be removed from the Group'
    }

    def "Offene Mitgliedschaft des zu Entfernenden: #fall wird #ergebnis (DIV-53, Phase 4)"() {
        given:
        def ben = TestData.user(id: 2L)
        def offeneZeilen = [
                'eigene offene Zeile'          : [TestData.membership(userId: 1L), TestData.membership(userId: 2L)],
                'keine offene Zeile'           : [],
                'nur Zeilen anderer Mitglieder': [TestData.membership(userId: 1L), TestData.membership(userId: 3L)]
        ][fall]

        when:
        def fehler = null
        try {
            service.verifyHasOpenMembership(ben, offeneZeilen)
        } catch (NotMemberOfGroupException e) {
            fehler = e.message
        }

        then:
        fehler == meldung

        where:
        fall                            || ergebnis     | meldung
        'eigene offene Zeile'           || 'akzeptiert' | null
        'keine offene Zeile'            || 'abgelehnt'  | 'User with Id 2 has no open membership in the Group'
        'nur Zeilen anderer Mitglieder' || 'abgelehnt'  | 'User with Id 2 has no open membership in the Group'
    }

    def "Mitglied darf sich selbst aus der Gruppe entfernen"() {
        given:
        def member = TestData.user()
        def group = TestData.group(owner: TestData.user(), members: [member] as Set)

        when:
        service.verifyIsOwnerOrMemberToRemove(member, member, group)

        then:
        noExceptionThrown()
    }

    def "Einkaufsliste einer anderen Gruppe wird abgelehnt"() {
        given:
        def group = new Group(id: 1)
        def shoppingList = new ShoppingList(id: 1, group: new Group(id: 2))

        when:
        service.verifyShoppingListIsPartOfGroup(shoppingList, group)

        then:
        thrown(ShoppingListDoesNotBelongToGroupException)
    }

    def "Artikel einer anderen Einkaufsliste wird abgelehnt"() {
        given:
        def list = new ShoppingList(id: 1)
        def item = new ShoppingItem(id: 2, shoppingList: new ShoppingList(id: 3))

        when:
        service.verifyShoppingItemIsPartOfShoppingList(list, item)

        then:
        thrown(ShoppingItemDoesNotBelongToShoppingListException)
    }

    def "Artikel aus verschiedenen Gruppen werden gemeinsam abgelehnt"() {
        given:
        def items = [
                new AddEditShoppingItemDto(groupId: 1, shoppingListId: 1),
                new AddEditShoppingItemDto(groupId: 2, shoppingListId: 1)
        ]

        when:
        service.verifyAllShoppingItemsBelongToSameShoppingListAndGroup(items)

        then:
        thrown(IllegalArgumentException)
    }

    def "Kaufdatum #fall wird #ergebnis"() {
        given: 'Mitgliedschaft vom 05.06. bis 10.06.2025, bei mehreren Zeiträumen zusätzlich ab 20.06.2025 offen'
        def zeitraum = { LocalDate von, LocalDate bis ->
            TestData.membership(membershipStart: DateUtils.toDate(von), membershipEnd: bis ? DateUtils.toDate(bis) : null)
        }
        def gmh = offenesEnde
                ? [zeitraum(BEGINN, null)]
                : [zeitraum(BEGINN, ENDE)] + (zweiterZeitraum ? [zeitraum(LocalDate.of(2025, 6, 20), null)] : [])

        when:
        Exception fehler = null
        try {
            service.verifyDatePurchasedWithinMembershipPeriod(gmh, kaufdatum, 7L)
        } catch (DatePurchasedNotWithinMembershipPeriodException e) {
            fehler = e
        }

        then:
        (fehler == null) == erlaubt
        fehler == null || fehler.message == 'Date purchased is not within membership period'
        fehler == null || fehler.errorCode == ApiErrorCode.DATE_NOT_WITHIN_MEMBERSHIP
        fehler == null || fehler.errorDetails == [userId: 7L]

        where:
        fall                                    | kaufdatum                 | offenesEnde | zweiterZeitraum || erlaubt
        'am Beginntag'                          | BEGINN                    | false       | false           || true
        'am Endtag'                             | ENDE                      | false       | false           || true
        'innerhalb der Mitgliedschaft'          | LocalDate.of(2025, 6, 7)  | false       | false           || true
        'am Tag vor dem Beginn'                 | BEGINN.minusDays(1)       | false       | false           || false
        'am Tag nach dem Ende'                  | ENDE.plusDays(1)          | false       | false           || false
        'lange nach Beginn bei offenem Ende'    | LocalDate.of(2030, 1, 1)  | true        | false           || true
        'in der Lücke zwischen zwei Zeiträumen' | LocalDate.of(2025, 6, 15) | false       | true            || false
        'im zweiten Zeitraum'                   | LocalDate.of(2025, 6, 20) | false       | true            || true

        ergebnis = erlaubt ? 'akzeptiert' : 'abgelehnt'
    }

    def "Fehlendes Kaufdatum wird mit eigener Meldung abgelehnt"() {
        given:
        def gmh = [TestData.membership(membershipStart: DateUtils.toDate(BEGINN), membershipEnd: null)]

        when:
        service.verifyDatePurchasedWithinMembershipPeriod(gmh, null, 7L)

        then:
        def fehler = thrown(DatePurchasedNotWithinMembershipPeriodException)
        fehler.message == 'Date purchased is required'
        fehler.errorCode == ApiErrorCode.DATE_PURCHASED_REQUIRED
        fehler.errorDetails == [:]
    }

    // ----- Ausgleichszahlung (DIV-74) -----

    def "Ehemalige Partei (DIV-109): Kaufdatum #fall wird #ergebnis"() {
        given: 'Mitgliedschaften 05.06.–10.06.2025 und 20.06.–25.06.2025, in der Historie #reihenfolge'
        def zeitraum = { LocalDate von, LocalDate bis ->
            TestData.membership(membershipStart: DateUtils.toDate(von), membershipEnd: DateUtils.toDate(bis))
        }
        def gmh = [zeitraum(BEGINN, ENDE), zeitraum(LocalDate.of(2025, 6, 20), LocalDate.of(2025, 6, 25))]
        if (reihenfolge == 'umgekehrt') gmh = gmh.reverse()

        when:
        Exception fehler = null
        try {
            service.verifyDateOnOrAfterFirstMembershipStart(gmh, kaufdatum, 7L)
        } catch (DatePurchasedNotWithinMembershipPeriodException e) {
            fehler = e
        }

        then:
        (fehler == null) == erlaubt
        fehler == null || fehler.message == 'Date purchased is not within membership period'
        fehler == null || fehler.errorCode == ApiErrorCode.DATE_NOT_WITHIN_MEMBERSHIP
        fehler == null || fehler.errorDetails == [userId: 7L]

        where:
        fall                                     | kaufdatum                 | reihenfolge  || erlaubt
        'am Beginntag der ersten Mitgliedschaft' | BEGINN                    | 'sortiert'   || true
        'am Tag vor dem ersten Beginn'           | BEGINN.minusDays(1)       | 'sortiert'   || false
        'am Tag vor dem ersten Beginn'           | BEGINN.minusDays(1)       | 'umgekehrt'  || false
        'in der Lücke zwischen zwei Zeiträumen'  | LocalDate.of(2025, 6, 15) | 'sortiert'   || true
        'in der Lücke zwischen zwei Zeiträumen'  | LocalDate.of(2025, 6, 15) | 'umgekehrt'  || true
        'nach dem letzten Ende'                  | LocalDate.of(2026, 1, 1)  | 'sortiert'   || true

        ergebnis = erlaubt ? 'akzeptiert' : 'abgelehnt'
    }

    def "Ehemalige Partei (DIV-109): fehlendes Kaufdatum wird mit eigener Meldung abgelehnt"() {
        given:
        def gmh = [TestData.membership(membershipStart: DateUtils.toDate(BEGINN), membershipEnd: DateUtils.toDate(ENDE))]

        when:
        service.verifyDateOnOrAfterFirstMembershipStart(gmh, null, 7L)

        then:
        def fehler = thrown(DatePurchasedNotWithinMembershipPeriodException)
        fehler.errorCode == ApiErrorCode.DATE_PURCHASED_REQUIRED
        fehler.errorDetails == [:]
    }

    def "Ehemalige Partei (DIV-109): ohne Mitgliedschaftshistorie wie ein Nicht-Mitglied abgelehnt, mit Historie akzeptiert"() {
        given:
        def user = TestData.user()
        def historie = [TestData.membership(userId: user.id, membershipStart: DateUtils.toDate(BEGINN),
                membershipEnd: DateUtils.toDate(ENDE))]

        when:
        service.verifyHasMembershipHistory(user, historie)

        then:
        noExceptionThrown()

        when:
        service.verifyHasMembershipHistory(user, [])

        then:
        thrown(NotOwnerOrMemberOfGroupException)
    }

    def "isPartOfGroup: #rolle #ergebnis zur Gruppe"() {
        given:
        def owner = TestData.user()
        def mitglied = TestData.user()
        def group = TestData.group(owner: owner, members: [mitglied] as Set)
        def user = [Owner: owner, Mitglied: mitglied, Ehemaliger: TestData.user()][rolle]

        expect:
        service.isPartOfGroup(user, group) == erwartet

        where:
        rolle        || erwartet
        'Owner'      || true
        'Mitglied'   || true
        'Ehemaliger' || false

        ergebnis = erwartet ? 'gehört' : 'gehört nicht'
    }

    def "Gültige Ausgleichszahlung (Betrag #betrag) wird akzeptiert"() {
        given:
        def dto = new SettlementPaymentDto(betrag, 1L, new UserDto(id: 2L), TestData.REFERENCE_DATE)

        when:
        service.verifyValidSettlementPaymentForCreate(dto)

        then:
        noExceptionThrown()

        where:
        betrag << [0.01d, 1d, 30.1d, 30.10d, 1234.56d]
    }

    def "Betrag #betrag einer Ausgleichszahlung wird abgelehnt"() {
        when:
        service.verifyValidSettlementAmount(betrag)

        then:
        def e = thrown(InvalidSettlementPaymentException)
        e.message.contains(meldung)

        where:
        betrag                   || meldung
        null                     || "'amount'"
        0d                       || 'greater than 0'
        -0.01d                   || 'greater than 0'
        1.234d                   || 'at most 2 decimal'
        0.001d                   || 'at most 2 decimal'
        Double.NaN               || 'greater than 0'
        Double.POSITIVE_INFINITY || 'greater than 0'
    }

    def "Fehlendes Pflichtfeld #feld einer Ausgleichszahlung wird vor jedem Laden abgelehnt"() {
        given:
        def dto = new SettlementPaymentDto(30d, 1L, new UserDto(id: 2L), TestData.REFERENCE_DATE)
        aendern(dto)

        when:
        service.verifyValidSettlementPaymentForCreate(dto)

        then:
        def e = thrown(InvalidSettlementPaymentException)
        e.message == "Settlement payment field '$feld' is required".toString()

        where:
        feld            | aendern
        'groupId'       | { SettlementPaymentDto d -> d.groupId = null }
        'member'        | { SettlementPaymentDto d -> d.member = null }
        'member.id'     | { SettlementPaymentDto d -> d.member.id = null }
        'datePurchased' | { SettlementPaymentDto d -> d.datePurchased = null }
        'amount'        | { SettlementPaymentDto d -> d.amount = null }
    }

    def "Anlegen mit Zahler ohne Id wird vor jedem Laden abgelehnt, ohne Zahler und mit Zahler-Id akzeptiert (Phase 5)"() {
        given:
        def dto = new SettlementPaymentDto(30d, 1L, new UserDto(id: 2L), TestData.REFERENCE_DATE)
        dto.payer = payer

        when:
        def meldung = null
        try {
            service.verifyValidSettlementPaymentForCreate(dto)
        } catch (InvalidSettlementPaymentException e) {
            meldung = e.message
        }

        then:
        meldung == erwartet

        where:
        payer                || erwartet
        null                 || null
        new UserDto(id: 3L)  || null
        new UserDto()        || "Settlement payment field 'payer.id' is required"
    }

    def "Anlegen durch #rolle #ergebnis (Zahler 1, Empfänger 2)"() {
        when:
        def abgelehnt = false
        try {
            service.verifyIsPartyOfPayment(TestData.user(id: userId), TestData.user(id: 1L), TestData.user(id: 2L))
        } catch (NotPartyOfSettlementException ignored) {
            abgelehnt = true
        }

        then:
        abgelehnt == erwartetAbgelehnt

        where:
        rolle       | userId || erwartetAbgelehnt
        'Zahler'    | 1L     || false
        'Empfänger' | 2L     || false
        'Dritten'   | 3L     || true
        ergebnis = erwartetAbgelehnt ? 'wird abgelehnt' : 'ist erlaubt'
    }

    def "Ausgleichszahlung ohne Anfrage wird abgelehnt"() {
        when:
        service.verifyValidSettlementPaymentForCreate(null)

        then:
        thrown(InvalidSettlementPaymentException)
    }

    def "Zahler und Empfänger #fall"() {
        given:
        def anna = TestData.user(id: 1L)
        def empfaenger = TestData.user(id: empfaengerId)

        when:
        def abgelehnt = false
        try {
            service.verifyPayerIsNotReceiver(anna, empfaenger)
        } catch (InvalidSettlementPaymentException ignored) {
            abgelehnt = true
        }

        then:
        abgelehnt == erwartetAbgelehnt

        where:
        fall                                    | empfaengerId || erwartetAbgelehnt
        'sind dieselbe Person: abgelehnt'       | 1L           || true
        'sind verschiedene Personen: akzeptiert' | 2L          || false
    }

    def "Bearbeiten: fehlendes Pflichtfeld #feld wird vor jedem Laden abgelehnt, groupId ist nicht nötig"() {
        given:
        def dto = new SettlementPaymentDto(30d, null, new UserDto(id: 2L), TestData.REFERENCE_DATE)
        dto.id = 70L
        aendern(dto)

        when:
        def abgelehnt = null
        try {
            service.verifyValidSettlementPaymentForUpdate(dto)
        } catch (InvalidSettlementPaymentException e) {
            abgelehnt = e.message
        }

        then:
        abgelehnt == (feld ? "Settlement payment field '$feld' is required".toString() : null)

        where:
        feld            | aendern
        null            | { SettlementPaymentDto d -> }
        'id'            | { SettlementPaymentDto d -> d.id = null }
        'member'        | { SettlementPaymentDto d -> d.member = null }
        'member.id'     | { SettlementPaymentDto d -> d.member.id = null }
        'datePurchased' | { SettlementPaymentDto d -> d.datePurchased = null }
        'amount'        | { SettlementPaymentDto d -> d.amount = null }
    }

    def "Empfänger ändern: #fall"() {
        given:
        def zahler = TestData.user(id: 1L)
        def empfaenger = TestData.user(id: 2L)
        def settlement = TestData.settlement(id: 70L, payer: zahler, receiver: empfaenger)
        def handelnder = TestData.user(id: handelnderId)

        when:
        def abgelehnt = false
        try {
            service.verifyMayChangeReceiver(handelnder, settlement, TestData.user(id: neuerEmpfaengerId))
        } catch (ReceiverChangeNotAllowedException ignored) {
            abgelehnt = true
        }

        then:
        abgelehnt == erwartetAbgelehnt

        where:
        fall                                          | handelnderId | neuerEmpfaengerId || erwartetAbgelehnt
        'Zahler wechselt den Empfänger: erlaubt'      | 1L           | 3L                || false
        'Empfänger wechselt den Empfänger: abgelehnt' | 2L           | 3L                || true
        'Empfänger behält sich als Empfänger: erlaubt' | 2L          | 2L                || false
    }

    def "Einkauf mit Ausgleichszahlung ist über normale Endpunkte gesperrt, ohne erlaubt"() {
        when:
        service.verifyCartIsNotSettlement(TestData.cart(id: 5L, settlement: TestData.settlement(id: 70L)))

        then:
        def e = thrown(SettlementCartNotEditableException)
        e.message.contains('Cart with Id 5')

        when:
        service.verifyCartIsNotSettlement(TestData.cart(id: 6L))

        then:
        noExceptionThrown()
    }

    def "Settlement-Kategorie ist für normale Einkäufe gesperrt, andere Kategorien nicht"() {
        when:
        service.verifyCategoryIsNotSettlement(TestData.category(id: 20L, settlement: true))

        then:
        thrown(SettlementCategoryNotAllowedException)

        when:
        service.verifyCategoryIsNotSettlement(TestData.category(id: 21L))

        then:
        noExceptionThrown()
    }

    def "#rolle #ergebnis Ausgleichszahlung ändern oder löschen"() {
        given:
        def settlement = TestData.settlement(id: 70L, payer: TestData.user(id: 1L), receiver: TestData.user(id: 2L))
        def user = TestData.user(id: userId)

        when:
        def abgelehnt = false
        try {
            service.verifyIsPartyOfSettlement(user, settlement)
        } catch (NotPartyOfSettlementException ignored) {
            abgelehnt = true
        }

        then:
        abgelehnt == erwartetAbgelehnt

        where:
        rolle        | userId || erwartetAbgelehnt
        'Zahler'     | 1L     || false
        'Empfänger'  | 2L     || false
        'Dritter'    | 3L     || true
        ergebnis = erwartetAbgelehnt ? 'darf keine' : 'darf die'
    }

    def "Währungswechsel: Buchungen #hasBookings, Bestätigung #confirmed -> abgelehnt #erwartetAbgelehnt"() {
        when: "nur bei tatsächlichem Wechsel aufgerufen (DIV-77)"
        def abgelehnt = false
        try {
            service.verifyCurrencyChangeConfirmed(hasBookings, confirmed)
        } catch (CurrencyChangeConfirmationRequiredException ignored) {
            abgelehnt = true
        }

        then:
        abgelehnt == erwartetAbgelehnt

        where:
        hasBookings | confirmed || erwartetAbgelehnt
        false       | null      || false
        false       | false     || false
        false       | true      || false
        true        | null      || true
        true        | false     || true
        true        | true      || false
    }

    def "Kaufdatum #fall (heute 2026-12-20): Code #erwarteterCode (DIV-136)"() {
        when:
        ApiErrorCode code = null
        try {
            service.verifyDatePurchasedNotInFuture(gesendet, LocalDate.of(2026, 12, 20))
        } catch (DatePurchasedNotWithinMembershipPeriodException e) {
            code = e.errorCode
            assert e.message == 'Date purchased must not be in the future'
            assert e.errorDetails == [:]
        }

        then:
        code == erwarteterCode

        where: 'fehlendes Datum meldet die Mitgliedschaftsprüfung (DATE_PURCHASED_REQUIRED), nicht diese Prüfung'
        fall             | gesendet                   || erwarteterCode
        'nicht gesendet' | null                       || null
        'vor Jahren'     | LocalDate.of(2019, 1, 1)   || null
        'gestern'        | LocalDate.of(2026, 12, 19) || null
        'heute'          | LocalDate.of(2026, 12, 20) || null
        'morgen'         | LocalDate.of(2026, 12, 21) || ApiErrorCode.DATE_PURCHASED_IN_FUTURE
        'in einem Jahr'  | LocalDate.of(2027, 12, 20) || ApiErrorCode.DATE_PURCHASED_IN_FUTURE
    }

    def "Gruppenbeginn #fall (heute 2026-12-20): abgelehnt #erwartetAbgelehnt (DIV-132)"() {
        when:
        def abgelehnt = false
        try {
            service.verifyGroupStartDateNotInFuture(gesendet, LocalDate.of(2026, 12, 20))
        } catch (InvalidGroupStartDateException e) {
            abgelehnt = e.message == 'Group start date must not be in the future'
        }

        then:
        abgelehnt == erwartetAbgelehnt

        where:
        fall              | gesendet                   || erwartetAbgelehnt
        'nicht gesendet'  | null                       || false
        'vor Jahren'      | LocalDate.of(2019, 1, 1)   || false
        'gestern'         | LocalDate.of(2026, 12, 19) || false
        'heute'           | LocalDate.of(2026, 12, 20) || false
        'morgen'          | LocalDate.of(2026, 12, 21) || true
    }

    def "Cart-Betrag #betrag: abgelehnt #erwartetAbgelehnt (DIV-77)"() {
        when:
        def abgelehnt = false
        try {
            service.verifyCartAmountHasAtMostTwoDecimals(betrag)
        } catch (InvalidAmountException ignored) {
            abgelehnt = true
        }

        then:
        abgelehnt == erwartetAbgelehnt

        where:
        betrag               || erwartetAbgelehnt
        12d                  || false
        12.5d                || false
        12.50d               || false
        -3.99d               || false
        null                 || false
        12.345d              || true
        0.30000000000000004d || true
    }

    /** BindingResult wie nach @Valid, mit genau einem Feldfehler (Fehlercode beliebig). */
    private static BindingResult bindingResultMitFehlerAn(Object dto, String feld) {
        def bindingResult = new BeanPropertyBindingResult(dto, "request")
        bindingResult.rejectValue(feld, "invalid")
        bindingResult
    }
}
