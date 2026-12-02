package com.github.svenfran.budgetapp.budgetappbackend.service

import com.github.svenfran.budgetapp.budgetappbackend.constants.InvitationRevokeReason
import com.github.svenfran.budgetapp.budgetappbackend.constants.SessionRevokeReason
import com.github.svenfran.budgetapp.budgetappbackend.dto.PasswordChangeDto
import com.github.svenfran.budgetapp.budgetappbackend.dto.SettlementPaymentDto
import com.github.svenfran.budgetapp.budgetappbackend.dto.UserDto
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.InvalidPasswordException
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.WrongPasswordException
import com.github.svenfran.budgetapp.budgetappbackend.helper.DateUtils
import com.github.svenfran.budgetapp.budgetappbackend.repository.CartRepository
import com.github.svenfran.budgetapp.budgetappbackend.repository.CartTemplateRepository
import com.github.svenfran.budgetapp.budgetappbackend.repository.GroupInvitationRepository
import com.github.svenfran.budgetapp.budgetappbackend.repository.GroupRepository
import com.github.svenfran.budgetapp.budgetappbackend.repository.SettlementRepository
import com.github.svenfran.budgetapp.budgetappbackend.repository.ShoppingPurchaseRepository
import com.github.svenfran.budgetapp.budgetappbackend.repository.UserRepository
import com.github.svenfran.budgetapp.budgetappbackend.service.auth.PasswordResetResult
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.IntegrationSpec
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.TestData
import org.slf4j.Logger
import org.slf4j.LoggerFactory
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.context.i18n.LocaleContextHolder
import org.springframework.security.crypto.password.PasswordEncoder
import org.springframework.validation.BeanPropertyBindingResult

import java.time.LocalDate

class UserProfileServiceIntegrationSpec extends IntegrationSpec {

    private static final Logger LOG = LoggerFactory.getLogger(UserProfileServiceIntegrationSpec)

    @Autowired UserProfileService userProfileService
    @Autowired CartTemplateRepository cartTemplateRepository
    @Autowired GroupRepository groupRepository
    @Autowired ShoppingPurchaseRepository shoppingPurchaseRepository
    @Autowired SettlementService settlementService
    @Autowired SettlementRepository settlementRepository
    @Autowired CartRepository cartRepository
    @Autowired AuthSessionService authSessionService
    @Autowired PasswordEncoder passwordEncoder
    @Autowired UserRepository userRepository
    @Autowired PasswordResetCodeService passwordResetCodeService
    @Autowired GroupInvitationRepository groupInvitationRepository

    /** Bodies gesendeter Mails (Passwort-Reset liest den Code daraus). */
    List<String> mails = []

    def setup() {
        emailSenderService.sendEmail(*_) >> { String to, String body, String subject -> mails << body }
    }

    def "Konto löschen als Owner löst delete-group für die eigene Gruppe mit den aktiven Mitgliedern aus"() {
        given:
        def ben = fixtures.user()
        def wg = fixtures.group(members: [ben])
        def groupId = wg.group.id
        def ownerId = wg.owner.id
        def benId = ben.id
        flushAndClear()
        loginAs(wg.owner)
        LOG.info('Szenario: Gruppe {}, Owner {} (angemeldet) löscht sein Konto, Mitglied {}', groupId, ownerId, benId)

        when:
        userProfileService.deleteUserProfile(ownerId)
        LOG.info('userProfileService.deleteUserProfile(Nutzer {}) aufgerufen', ownerId)

        then:
        1 * notificationService.sendGroupDeletedNotification(
                { it*.userId as Set == [ownerId, benId] as Set },
                { it.id == groupId })
        0 * notificationService._
    }

    def "Konto löschen als Owner einer Gruppe mit Ausgleichszahlung löscht Gruppe, Settlement und beide Einkäufe"() {
        given: "DIV-74: cart.settlement_id verweist auf settlement"
        LocaleContextHolder.setLocale(Locale.GERMAN)
        def ben = fixtures.user()
        def wg = fixtures.group(members: [ben])
        def (groupId, ownerId) = [wg.group.id, wg.owner.id]
        flushAndClear()
        loginAs(wg.owner)
        def carts = settlementService.addSettlementPayment(
                new SettlementPaymentDto(30d, groupId, new UserDto(id: ben.id), TestData.REFERENCE_DATE))
        def settlementId = carts[0].settlementId
        flushAndClear()
        LOG.info('Szenario: Nutzer {} (angemeldet) ist Owner von Gruppe {} mit Mitglied {} und Settlement {} (Carts {})',
                ownerId, groupId, ben.id, settlementId, carts*.id)

        when:
        userProfileService.deleteUserProfile(ownerId)
        flushAndClear()
        def gruppeVorhanden = groupRepository.existsById(groupId)
        def settlementVorhanden = settlementRepository.existsById(settlementId)
        def verbliebeneCarts = carts*.id.findAll { cartRepository.existsById(it) }
        LOG.info('userProfileService.deleteUserProfile(Nutzer {}) -> Gruppe vorhanden {}, Settlement vorhanden {}, verbliebene Carts {}',
                ownerId, gruppeVorhanden, settlementVorhanden, verbliebeneCarts)

        then:
        !gruppeVorhanden
        !settlementVorhanden
        verbliebeneCarts.isEmpty()

        cleanup:
        LocaleContextHolder.resetLocaleContext()
    }

    def "Konto löschen als Owner löscht die Einkaufshistorie seiner Gruppe; Gruppen, in denen er Mitglied ist, behalten ihre"() {
        given:
        def owner = fixtures.user()
        def eigeneWg = fixtures.group(owner: owner)
        def andereWg = fixtures.group(members: [owner])
        def eigeneGroupId = eigeneWg.group.id
        def kaufId = fixtures.purchase(fixtures.shoppingList(eigeneWg)).id
        def andererKaufId = fixtures.purchase(fixtures.shoppingList(andereWg)).id
        def ownerId = owner.id
        flushAndClear()
        loginAs(owner)
        LOG.info('Szenario: Nutzer {} (angemeldet) ist Owner von Gruppe {} mit Kauf {} und Mitglied von Gruppe {} mit Kauf {}',
                ownerId, eigeneGroupId, kaufId, andereWg.group.id, andererKaufId)

        when:
        userProfileService.deleteUserProfile(ownerId)
        flushAndClear()
        def gruppeVorhanden = groupRepository.existsById(eigeneGroupId)
        def verbliebeneKaeufe = [kaufId, andererKaufId].findAll { shoppingPurchaseRepository.existsById(it) }
        LOG.info('userProfileService.deleteUserProfile(Nutzer {}) -> Gruppe {} vorhanden {}, verbliebene Käufe {}',
                ownerId, eigeneGroupId, gruppeVorhanden, verbliebeneKaeufe)

        then:
        !gruppeVorhanden
        verbliebeneKaeufe == [andererKaufId]
    }

    def "Konto löschen als Owner löscht seine Gruppe samt Einladungen; als Mitglied bleiben Gruppe und Einladung bestehen (DIV-125)"() {
        given:
        def owner = fixtures.user()
        def eigeneWg = fixtures.group(owner: owner)
        def andereWg = fixtures.group(members: [owner])
        def eigeneGroupId = eigeneWg.group.id
        def andereGroupId = andereWg.group.id
        def ownerId = owner.id
        def eigeneEinladungId = fixtures.groupInvitation(eigeneWg).id
        def beendeteEinladungId = fixtures.groupInvitation(eigeneWg, revokedAt: TestData.REFERENCE_DATE.atStartOfDay().minusDays(1),
                revokeReason: InvitationRevokeReason.REVOKED).id
        def andereEinladungId = fixtures.groupInvitation(andereWg).id
        flushAndClear()
        loginAs(owner)
        LOG.info('Szenario: Nutzer {} (angemeldet) ist Owner von Gruppe {} (Einladungen {}, {}) und Mitglied von Gruppe {} (Einladung {})',
                ownerId, eigeneGroupId, eigeneEinladungId, beendeteEinladungId, andereGroupId, andereEinladungId)

        when:
        userProfileService.deleteUserProfile(ownerId)
        flushAndClear()
        def eigeneVorhanden = groupRepository.existsById(eigeneGroupId)
        def andereMitglieder = groupRepository.findById(andereGroupId).get().members*.id
        def verbleibend = [eigeneEinladungId, beendeteEinladungId, andereEinladungId]
                .findAll { groupInvitationRepository.existsById(it) }
        LOG.info('userProfileService.deleteUserProfile(Nutzer {}) -> Gruppe {} vorhanden {}, Mitglieder Gruppe {}: {}, verbleibende Einladungen {}',
                ownerId, eigeneGroupId, eigeneVorhanden, andereGroupId, andereMitglieder, verbleibend)

        then:
        !eigeneVorhanden
        !andereMitglieder.contains(ownerId)
        verbleibend == [andereEinladungId]
    }

    def "Konto löschen als Owner und gleichzeitig Mitglied der eigenen Gruppe löscht die Gruppe genau einmal"() {
        given: 'der Owner steht zusätzlich in members (kommt bei Altdaten vor, siehe GroupService.getDistinctGroupsByMemberOrOwner)'
        def owner = fixtures.user()
        def wg = fixtures.group(owner: owner, members: [owner])
        def groupId = wg.group.id
        def ownerId = owner.id
        flushAndClear()
        loginAs(owner)
        LOG.info('Szenario: Nutzer {} ist Owner und Mitglied von Gruppe {}', ownerId, groupId)

        when:
        userProfileService.deleteUserProfile(ownerId)
        flushAndClear()
        def gruppeVorhanden = groupRepository.existsById(groupId)
        LOG.info('userProfileService.deleteUserProfile(Nutzer {}) -> Gruppe {} vorhanden {}', ownerId, groupId, gruppeVorhanden)

        then:
        !gruppeVorhanden
        1 * notificationService.sendGroupDeletedNotification(_, { it.id == groupId })
    }

    def "Konto löschen als Mitglied beendet seine aktiven Templates der Gruppe zum heutigen Tag (testClock)"() {
        given:
        def ben = fixtures.user()
        def wg = fixtures.group(members: [ben])
        def miete = fixtures.cart(wg, user: ben, title: 'Miete')
        def template = fixtures.template(miete)
        testClock.today = LocalDate.of(2025, 7, 1)
        def groupId = wg.group.id
        def benId = ben.id
        def templateId = template.id
        flushAndClear()
        loginAs(ben)
        LOG.info('Szenario: heute {}, Gruppe {}, Owner {}, Mitglied {} (angemeldet) löscht sein Konto; aktives Template {} von Ben',
                testClock.today, groupId, wg.owner.id, benId, templateId)

        when:
        userProfileService.deleteUserProfile(benId)
        flushAndClear()
        def gespeichert = cartTemplateRepository.findById(templateId).get()
        LOG.info('userProfileService.deleteUserProfile(Nutzer {}) -> Template {} active {}, endDate {}',
                benId, templateId, gespeichert.active, gespeichert.endDate)

        then:
        !gespeichert.active
        gespeichert.endDate == LocalDate.of(2025, 7, 1)
    }

    def "Konto löschen als Mitglied lässt die Einkäufe der übrigen Gruppenmitglieder unverändert (DIV-39)"() {
        given: "Einkauf des Owners"
        def ben = fixtures.user()
        def wg = fixtures.group(members: [ben])
        def ownerCart = fixtures.cart(wg, amount: 60d)
        def (groupId, benId, ownerCartId) = [wg.group.id, ben.id, ownerCart.id]
        flushAndClear()
        loginAs(ben)
        LOG.info('Szenario: Gruppe {}, Owner {}, Mitglied {} (angemeldet) löscht sein Konto; Einkauf {} des Owners 60.00',
                groupId, wg.owner.id, benId, ownerCartId)

        when:
        LOG.info('Start: userProfileService.deleteUserProfile(Nutzer {})', benId)
        userProfileService.deleteUserProfile(benId)
        flushAndClear()
        LOG.info('Ende: userProfileService.deleteUserProfile(Nutzer {}) inkl. Flush', benId)
        def gespeichert = cartRepository.findById(ownerCartId).get()
        LOG.info('userProfileService.deleteUserProfile(Nutzer {}) -> Einkauf {}: deleted {}', benId, ownerCartId,
                gespeichert.deleted)

        then: "kein Löschkennzeichen für den Einkauf des Owners"
        !gespeichert.deleted
    }

    // Widerruf aller Sessions (DIV-65, E4)

    def "#aktion widerruft alle Sessions des Nutzers mit Grund #grund, Sessions anderer Nutzer bleiben"() {
        given:
        def anna = fixtures.user(email: 'anna@example.de', password: passwordEncoder.encode('alt'))
        def ben = fixtures.user()
        def annaSessions = [authSessionService.createSession(anna, 'device-1'), authSessionService.createSession(anna, 'device-2')]*.sessionId()
        def benSession = authSessionService.createSession(ben, 'device-1').sessionId()
        def annaId = anna.id
        flushAndClear()
        loginAs(anna)
        LOG.info('Szenario: Nutzer {} (angemeldet) mit Sessions {}, Nutzer {} mit Session {}; {}', annaId, annaSessions,
                ben.id, benSession, aktion)

        when:
        ausfuehren(aktion, annaId)
        def stand = widerrufsgruende(annaSessions + [benSession])
        LOG.info('{} -> Widerrufsgründe {}', aktion, stand)

        then:
        annaSessions.every { stand[it] == grund }
        stand[benSession] == null

        where:
        aktion            || grund
        'Passwort ändern' || SessionRevokeReason.PASSWORD_CHANGED
        'Passwort-Reset'  || SessionRevokeReason.PASSWORD_RESET
        'E-Mail ändern'   || SessionRevokeReason.EMAIL_CHANGED
    }

    def "Fehlgeschlagene Passwortänderung (falsches altes Passwort) widerruft keine Session"() {
        given:
        def anna = fixtures.user(password: passwordEncoder.encode('alt'))
        def sessionId = authSessionService.createSession(anna, 'device-1').sessionId()
        def annaId = anna.id
        flushAndClear()
        loginAs(anna)
        LOG.info('Szenario: Nutzer {} (angemeldet) mit Session {}, Passwortänderung mit falschem alten Passwort', annaId, sessionId)

        when:
        LOG.info('userProfileService.changePassword(Nutzer {}, altes Passwort falsch), erwartet WrongPasswordException', annaId)
        userProfileService.changePassword(new PasswordChangeDto(annaId, 'falsch', 'neu'))

        then:
        thrown(WrongPasswordException)
        widerrufsgruende([sessionId]) == [(sessionId): null]
    }

    def "Passwortänderung mit ungültigem neuen Passwort (#fall) speichert nichts und widerruft keine Session (DIV-121)"() {
        given:
        def anna = fixtures.user(password: passwordEncoder.encode('alt'))
        def sessionId = authSessionService.createSession(anna, 'device-1').sessionId()
        def annaId = anna.id
        flushAndClear()
        def hashVorher = userRepository.findById(annaId).orElseThrow().password
        loginAs(anna)
        LOG.info('Szenario: Nutzer {} (angemeldet) mit Session {}, Passwortänderung auf ungültiges Passwort ({})', annaId,
                sessionId, fall)

        when:
        userProfileService.changePassword(new PasswordChangeDto(annaId, 'alt', neu))

        then:
        thrown(InvalidPasswordException)
        flushAndClear()
        userRepository.findById(annaId).orElseThrow().password == hashVorher
        widerrufsgruende([sessionId]) == [(sessionId): null]

        where:
        fall              | neu
        '5 Zeichen'       | 'abcde'
        'mit Leerzeichen' | 'neues passwort'
    }

    def "E-Mail-Änderung auf die eigene Adresse in anderer Schreibweise widerruft keine Session"() {
        given:
        def anna = fixtures.user(email: 'anna@example.de')
        def sessionId = authSessionService.createSession(anna, 'device-1').sessionId()
        def annaId = anna.id
        flushAndClear()
        loginAs(anna)
        LOG.info('Szenario: Nutzer {} (anna@example.de, angemeldet) mit Session {}, ändert E-Mail auf Anna@Example.de', annaId, sessionId)

        when:
        def dto = new UserDto(id: annaId, userEmail: 'Anna@Example.de')
        def antwort = userProfileService.changeUserEmail(dto, new BeanPropertyBindingResult(dto, 'dto'))
        def stand = widerrufsgruende([sessionId])
        LOG.info('changeUserEmail -> {}; Widerrufsgründe {}', antwort.userEmail, stand)

        then:
        antwort.userEmail == 'anna@example.de'
        stand == [(sessionId): null]
    }

    def "Konto löschen entfernt alle Sessions und Refresh Tokens des Nutzers, andere bleiben"() {
        given:
        def anna = fixtures.user()
        def ben = fixtures.user()
        def annaSessions = [authSessionService.createSession(anna, 'device-1'), authSessionService.createSession(anna, 'device-2')]*.sessionId()
        def benSession = authSessionService.createSession(ben, 'device-1').sessionId()
        def annaId = anna.id
        flushAndClear()
        loginAs(anna)
        LOG.info('Szenario: Nutzer {} (angemeldet) mit Sessions {} löscht sein Konto, Nutzer {} mit Session {}', annaId,
                annaSessions, ben.id, benSession)

        when:
        userProfileService.deleteUserProfile(annaId)
        def sessions = vorhandeneSessions(annaSessions + [benSession])
        def tokens = entityManager.createQuery(
                'select count(t) from RefreshToken t where t.session.id in :ids', Long)
                .setParameter('ids', annaSessions).singleResult
        LOG.info('deleteUserProfile(Nutzer {}) -> vorhandene Sessions {}, Refresh Tokens von Nutzer {}: {}', annaId,
                sessions, annaId, tokens)

        then:
        sessions == [benSession]
        tokens == 0
    }

    /** Führt die Profilaktion für den angemeldeten Nutzer aus (anna@example.de, Passwort alt). */
    private void ausfuehren(String aktion, Long userId) {
        switch (aktion) {
            case 'Passwort ändern' -> userProfileService.changePassword(new PasswordChangeDto(userId, 'alt', 'neues-passwort'))
            case 'Passwort-Reset' -> {
                // zweistufig (DIV-121): Code anfordern, aus der gemockten Mail lesen, bestätigen
                passwordResetCodeService.issueCode('anna@example.de')
                def code = (mails.last() =~ /<b>(\d{6})<\/b>/)[0][1]
                assert passwordResetCodeService.confirm('anna@example.de', code, 'neues-passwort') instanceof PasswordResetResult.Success
            }
            case 'E-Mail ändern' -> {
                def dto = new UserDto(id: userId, userEmail: 'anna.neu@example.de')
                userProfileService.changeUserEmail(dto, new BeanPropertyBindingResult(dto, 'dto'))
            }
            default -> throw new IllegalArgumentException(aktion)
        }
    }

    /** Widerrufsgrund je Session-Id (null = aktiv); JPQL, Hibernate flusht vorher. */
    private Map<Long, SessionRevokeReason> widerrufsgruende(List<Long> sessionIds) {
        entityManager.createQuery('select s.id, s.revokeReason from AuthSession s where s.id in :ids', Object[])
                .setParameter('ids', sessionIds)
                .resultList
                .collectEntries { [(it[0] as Long): it[1] as SessionRevokeReason] }
    }

    private List<Long> vorhandeneSessions(List<Long> sessionIds) {
        entityManager.createQuery('select s.id from AuthSession s where s.id in :ids order by s.id', Long)
                .setParameter('ids', sessionIds)
                .resultList
    }
}
