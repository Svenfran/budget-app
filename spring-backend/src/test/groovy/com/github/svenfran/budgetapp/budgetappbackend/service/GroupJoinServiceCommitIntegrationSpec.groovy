package com.github.svenfran.budgetapp.budgetappbackend.service

import com.github.svenfran.budgetapp.budgetappbackend.config.ClientIp
import com.github.svenfran.budgetapp.budgetappbackend.constants.LoginAttemptScope
import com.github.svenfran.budgetapp.budgetappbackend.dto.GroupInvitationAcceptDto
import com.github.svenfran.budgetapp.budgetappbackend.dto.GroupInvitationCodeDto
import com.github.svenfran.budgetapp.budgetappbackend.dto.RemoveGroupMemberDto
import com.github.svenfran.budgetapp.budgetappbackend.dto.UserDto
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.InvalidGroupInvitationException
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.TooManyGroupInvitationAttemptsException
import com.github.svenfran.budgetapp.budgetappbackend.helper.LoginAttemptKeys
import com.github.svenfran.budgetapp.budgetappbackend.repository.UserRepository
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.DatabaseCleaner
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.IntegrationSpec
import org.slf4j.Logger
import org.slf4j.LoggerFactory
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.security.core.context.SecurityContextHolder
import org.springframework.transaction.annotation.Propagation
import org.springframework.transaction.annotation.Transactional
import org.springframework.validation.BeanPropertyBindingResult

/**
 * Fassade GroupJoinService über Commit-Grenzen (DIV-125): Der Rate-Limit-Zähler committet in einer eigenen
 * Transaktion vor der Fachtransaktion – ein gescheiterter Versuch bleibt gezählt, ein abgewiesener (429) nicht. Das
 * Budget hängt an der User-ID (bleibt nach einer E-Mail-Änderung erschöpft). Die Fachtransaktion lädt den Nutzer selbst
 * (die Fassade übergibt nur die ID). Codes werden nicht geloggt.
 *
 * Commit-abhängig: keine Test-Transaktion, Aufräumen vor jedem Feature; Aufrufe ohne äußere Transaktion wie im
 * Controller.
 */
@Transactional(propagation = Propagation.NOT_SUPPORTED)
class GroupJoinServiceCommitIntegrationSpec extends IntegrationSpec {

    private static final Logger LOG = LoggerFactory.getLogger(GroupJoinServiceCommitIntegrationSpec)

    private static final ClientIp IP = new ClientIp('192.0.2.77', ClientIp.Source.HEADER)

    @Autowired GroupJoinService groupJoinService
    @Autowired GroupInvitationService groupInvitationService
    @Autowired UserProfileService userProfileService
    @Autowired GroupService groupService
    @Autowired UserRepository userRepository
    @Autowired LoginAttemptKeys keys
    @Autowired JdbcTemplate jdbcTemplate
    @Autowired DatabaseCleaner databaseCleaner

    def setup() {
        databaseCleaner.truncateAll()
    }

    def cleanup() {
        SecurityContextHolder.clearContext()
    }

    def "Ungültiger Code: 404-Exception, der Versuch bleibt gezählt"() {
        given:
        def anna = fixtures.user()
        loginAs(anna)
        LOG.info('Szenario: Nutzer {}, Vorschau mit unbekanntem Code', anna.id)

        when:
        LOG.info('groupJoinService.preview(unbekannter Code), erwartet InvalidGroupInvitationException')
        groupJoinService.preview(new GroupInvitationCodeDto('ZZZZ-ZZZZ'), IP)

        then:
        thrown(InvalidGroupInvitationException)
        zaehler(anna.id) == 1
    }

    def "Formal ungültiger Code zählt ebenfalls, bevor er abgelehnt wird"() {
        given:
        def anna = fixtures.user()
        loginAs(anna)
        LOG.info('Szenario: Nutzer {}, Vorschau mit formal ungültigem Code', anna.id)

        when:
        LOG.info('groupJoinService.preview(formal ungültig), erwartet InvalidGroupInvitationException')
        groupJoinService.preview(new GroupInvitationCodeDto('0OIL'), IP)

        then:
        thrown(InvalidGroupInvitationException)
        zaehler(anna.id) == 1
    }

    def "Der 21. Versuch wird mit 429 abgewiesen und zählt nicht mit"() {
        given:
        def anna = fixtures.user()
        loginAs(anna)
        20.times { versuch { groupJoinService.preview(new GroupInvitationCodeDto('ZZZZ-ZZZZ'), IP) } }
        LOG.info('Szenario: Nutzer {} hat 20 Versuche verbraucht', anna.id)

        when:
        def ergebnis = versuch { groupJoinService.preview(new GroupInvitationCodeDto('ZZZZ-ZZZZ'), IP) }
        def stand = zaehler(anna.id)
        LOG.info('21. Versuch -> {}, Zähler danach {}', ergebnis, stand)

        then:
        ergebnis == '429'
        stand == 20
    }

    def "Nach einer E-Mail-Änderung bleibt das Budget erschöpft (Zähler an der User-ID)"() {
        given:
        def anna = fixtures.user(email: 'gjs-anna@example.org')
        loginAs(anna)
        20.times { versuch { groupJoinService.preview(new GroupInvitationCodeDto('ZZZZ-ZZZZ'), IP) } }
        def dto = new UserDto(id: anna.id, userEmail: 'gjs-anna-neu@example.org')
        userProfileService.changeUserEmail(dto, new BeanPropertyBindingResult(dto, 'dto'))
        loginAs(userRepository.findById(anna.id).get())
        LOG.info('Szenario: Nutzer {} hat 20 Versuche verbraucht und danach die E-Mail geändert', anna.id)

        when:
        def ergebnis = versuch { groupJoinService.preview(new GroupInvitationCodeDto('ZZZZ-ZZZZ'), IP) }
        LOG.info('Versuch nach E-Mail-Änderung -> {}', ergebnis)

        then:
        ergebnis == '429'
    }

    def "Vorschau über die Fassade ohne äußere Transaktion: alreadyMember für #rolle ist #erwartet"() {
        given:
        def anna = fixtures.user()
        def ben = fixtures.user()
        def fremd = fixtures.user()
        def wg = fixtures.group(owner: anna, members: [ben])
        loginAs(anna)
        def code = groupInvitationService.createInvitation(wg.group.id).invitation().code
        def nutzer = [Owner: anna, Mitglied: ben, Fremder: fremd][rolle]
        loginAs(nutzer)
        LOG.info('Szenario: Gruppe {}, Owner {}, Mitglied {}, Fremder {}; Vorschau als {}', wg.group.id, anna.id, ben.id,
                fremd.id, rolle)

        when:
        def vorschau = groupJoinService.preview(new GroupInvitationCodeDto(code.toLowerCase()), IP)
        LOG.info('preview als {} -> {} Mitglieder, alreadyMember {}', rolle, vorschau.memberCount, vorschau.alreadyMember)

        then:
        vorschau.memberCount == 2
        vorschau.alreadyMember == erwartet
        zaehler(nutzer.id) == 1

        where:
        rolle      || erwartet
        'Owner'    || true
        'Mitglied' || true
        'Fremder'  || false
    }

    // ----- Beitritt (Phase 5) -----

    def "Beitritt über die Fassade ohne äußere Transaktion: Mitgliedschaft und Historie gespeichert, zweiter Beitritt abgelehnt"() {
        given:
        def wg = fixtures.group()
        def cleo = fixtures.user()
        def code = einladung(wg)
        loginAs(cleo)
        LOG.info('Szenario: Gruppe {} mit Einladung; Cleo {} tritt über die Fassade bei, danach ein zweites Mal', wg.group.id, cleo.id)

        when:
        def gruppe = groupJoinService.join(new GroupInvitationAcceptDto(code, null), IP)
        def zweiter = versuchBeitritt { groupJoinService.join(new GroupInvitationAcceptDto(code, null), IP) }
        def mitglieder = mitglieder(wg.group.id)
        def historie = offeneHistorie(wg.group.id, cleo.id)
        def stand = zaehler(cleo.id)
        LOG.info('join -> Gruppe {}; zweiter Versuch -> {}; Mitglieder {}, offene Historie Cleo {}, Zähler {}', gruppe.id,
                zweiter, mitglieder, historie, stand)

        then:
        gruppe.id == wg.group.id
        zweiter == 'MemberAlreadyExistsException'
        mitglieder == [cleo.id]
        historie == 1
        stand == 2
        1 * notificationService.sendGroupMemberAddedNotification(wg.group.id, _)
    }

    def "Vorschau und Beitritt verbrauchen dasselbe Budget: nach 20 Vorschauen wird der Beitritt abgewiesen"() {
        given:
        def wg = fixtures.group()
        def cleo = fixtures.user()
        def code = einladung(wg)
        loginAs(cleo)
        20.times { groupJoinService.preview(new GroupInvitationCodeDto(code), IP) }
        LOG.info('Szenario: Cleo {} hat 20 Vorschauen für Gruppe {} abgerufen', cleo.id, wg.group.id)

        when:
        def ergebnis = versuchBeitritt { groupJoinService.join(new GroupInvitationAcceptDto(code, null), IP) }
        def mitglieder = mitglieder(wg.group.id)
        LOG.info('Beitritt -> {}, Mitglieder {}', ergebnis, mitglieder)

        then:
        ergebnis == 'TooManyGroupInvitationAttemptsException'
        mitglieder == []
    }

    def "Scheitert der Beitritt nach begonnenen Schreibzugriffen, bleibt nichts zurück (Rollback), der Versuch bleibt gezählt"() {
        given: 'Ben war Mitglied, wurde entfernt (Einkauf gelöscht markiert) und tritt wieder bei; die Notification wirft vor dem Commit'
        def ben = fixtures.user()
        def wg = fixtures.group(members: [ben])
        def einkaufId = fixtures.cart(wg, user: ben).id
        loginAs(wg.owner)
        groupService.removeMemberFromGroup(new RemoveGroupMemberDto(id: wg.group.id, member: new UserDto(id: ben.id)))
        def code = einladung(wg)
        def historieVorher = historieGesamt(wg.group.id, ben.id)
        loginAs(userRepository.findById(ben.id).get())
        LOG.info('Szenario: Gruppe {}, Ben {} entfernt (Einkauf {} gelöscht, {} Historienzeile), tritt wieder bei; Notification wirft',
                wg.group.id, ben.id, einkaufId, historieVorher)

        when:
        def ergebnis = versuchBeitritt { groupJoinService.join(new GroupInvitationAcceptDto(code, null), IP) }
        def mitglieder = mitglieder(wg.group.id)
        def historieNachher = historieGesamt(wg.group.id, ben.id)
        def geloescht = jdbcTemplate.queryForObject('select is_deleted from cart where id = ?', Boolean, einkaufId)
        def stand = zaehler(ben.id)
        LOG.info('Beitritt -> {}; Mitglieder {}, Historienzeilen {}, Einkauf gelöscht {}, Zähler {}', ergebnis, mitglieder,
                historieNachher, geloescht, stand)

        then:
        1 * notificationService.sendGroupMemberAddedNotification(wg.group.id, _) >> { throw new IllegalStateException('Broker nicht erreichbar') }
        ergebnis == 'IllegalStateException'
        mitglieder == []
        historieNachher == historieVorher
        geloescht
        stand == 1
    }

    /** Erstellt als Owner eine Einladung (eigene Transaktion des Service) und liefert den Code im Anzeigeformat. */
    private String einladung(def wg) {
        loginAs(userRepository.findById(wg.owner.id).get())
        groupInvitationService.createInvitation(wg.group.id).invitation().code
    }

    /** "ok" oder der einfache Klassenname der geworfenen Exception. */
    private static String versuchBeitritt(Closure aufruf) {
        try {
            aufruf.call()
            'ok'
        } catch (Exception e) {
            e.class.simpleName
        }
    }

    private List<Long> mitglieder(Long groupId) {
        jdbcTemplate.queryForList('select user_id from group_members where group_id = ? order by user_id', Long, groupId)
    }

    private int offeneHistorie(Long groupId, Long userId) {
        jdbcTemplate.queryForObject('''
                select count(*) from group_membership_history
                where group_id = ? and user_id = ? and membership_end is null''', Integer, groupId, userId)
    }

    private int historieGesamt(Long groupId, Long userId) {
        jdbcTemplate.queryForObject('select count(*) from group_membership_history where group_id = ? and user_id = ?',
                Integer, groupId, userId)
    }

    /** "ok", "404" oder "429". */
    private static String versuch(Closure aufruf) {
        try {
            aufruf.call()
            'ok'
        } catch (InvalidGroupInvitationException ignored) {
            '404'
        } catch (TooManyGroupInvitationAttemptsException ignored) {
            '429'
        }
    }

    /** Zählerstand INVITE_ACCOUNT des Nutzers aus der Datenbank (committet), 0 ohne Zeile. */
    private int zaehler(Long userId) {
        jdbcTemplate.queryForList('select attempts from login_attempt where scope = ? and key_hash = ?', Integer,
                LoginAttemptScope.INVITE_ACCOUNT.name(), keys.inviteKeyHash(LoginAttemptScope.INVITE_ACCOUNT, userId, null))
                .find() ?: 0
    }
}
