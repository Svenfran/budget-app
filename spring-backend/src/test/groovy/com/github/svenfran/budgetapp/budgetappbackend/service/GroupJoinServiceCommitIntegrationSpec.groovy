package com.github.svenfran.budgetapp.budgetappbackend.service

import com.github.svenfran.budgetapp.budgetappbackend.config.ClientIp
import com.github.svenfran.budgetapp.budgetappbackend.constants.LoginAttemptScope
import com.github.svenfran.budgetapp.budgetappbackend.dto.GroupInvitationCodeDto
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
