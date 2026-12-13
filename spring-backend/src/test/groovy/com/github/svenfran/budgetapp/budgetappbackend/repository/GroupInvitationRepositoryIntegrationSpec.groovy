package com.github.svenfran.budgetapp.budgetappbackend.repository

import com.github.svenfran.budgetapp.budgetappbackend.constants.InvitationRevokeReason
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.IntegrationSpec
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.TestData
import org.hibernate.exception.ConstraintViolationException
import org.slf4j.Logger
import org.slf4j.LoggerFactory
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.dao.DataIntegrityViolationException
import org.springframework.jdbc.core.JdbcTemplate

import java.time.LocalDate

/**
 * Tabelle group_invitation (DIV-125, Changeset 20261202120000-1): Constraints aus Liquibase und eigene Abfragen.
 * Einladungen mit Platzhalter-Hash/-Ciphertext aus Fixtures; die Kryptografie prüft GroupInvitationCodesSpec.
 */
class GroupInvitationRepositoryIntegrationSpec extends IntegrationSpec {

    private static final Logger LOG = LoggerFactory.getLogger(GroupInvitationRepositoryIntegrationSpec)

    private static final def BEENDET_AM = TestData.REFERENCE_DATE.atStartOfDay().plusDays(1)

    @Autowired GroupInvitationRepository groupInvitationRepository
    @Autowired JdbcTemplate jdbcTemplate

    def "Zweite offene Einladung derselben Gruppe verletzt den partiellen Unique-Index"() {
        given:
        def wg = fixtures.group()
        def ersteId = fixtures.groupInvitation(wg).id
        LOG.info('Szenario: Gruppe {} mit offener Einladung {}', wg.group.id, ersteId)

        when:
        LOG.info('fixtures.groupInvitation(Gruppe {}) ein zweites Mal, erwartet DataIntegrityViolationException', wg.group.id)
        fixtures.groupInvitation(wg)

        then:
        def e = thrown(DataIntegrityViolationException)
        e.cause instanceof ConstraintViolationException
        (e.cause as ConstraintViolationException).constraintName == 'uq_group_invitation_open_per_group'
    }

    def "Nach dem Beenden ist eine neue offene Einladung derselben Gruppe erlaubt"() {
        given:
        def wg = fixtures.group()
        def alteId = fixtures.groupInvitation(wg, revokedAt: BEENDET_AM, revokeReason: InvitationRevokeReason.REVOKED).id
        flushAndClear()
        LOG.info('Szenario: Gruppe {} mit beendeter Einladung {}', wg.group.id, alteId)

        when:
        def neueId = fixtures.groupInvitation(wg).id
        flushAndClear()
        def offeneId = groupInvitationRepository.findFirstByGroupIdAndRevokedAtIsNull(wg.group.id).map { it.id }.orElse(null)
        LOG.info('neue Einladung {} gespeichert -> offene Einladung der Gruppe: {}', neueId, offeneId)

        then:
        offeneId == neueId
        neueId != alteId
    }

    def "Derselbe Code-Hash in zwei Gruppen verletzt den Unique-Constraint"() {
        given:
        def wg = fixtures.group()
        def urlaub = fixtures.group()
        def hash = 'ab' * 32
        fixtures.groupInvitation(wg, codeHash: hash)
        LOG.info('Szenario: Gruppe {} mit Einladung (Hash ab…), zweite Gruppe {}', wg.group.id, urlaub.group.id)

        when:
        LOG.info('fixtures.groupInvitation(Gruppe {}) mit demselben Hash, erwartet DataIntegrityViolationException', urlaub.group.id)
        fixtures.groupInvitation(urlaub, codeHash: hash)

        then:
        def e = thrown(DataIntegrityViolationException)
        (e.cause as ConstraintViolationException).constraintName == 'uq_group_invitation_code_hash'
    }

    def "Lookup per Code-Hash liefert Einladung bzw. nur die Gruppen-ID, unbekannter Hash nichts"() {
        given:
        def wg = fixtures.group()
        def hash = 'cd' * 32
        def einladungId = fixtures.groupInvitation(wg, codeHash: hash).id
        flushAndClear()
        LOG.info('Szenario: Gruppe {} mit Einladung {} (Hash cd…)', wg.group.id, einladungId)

        when:
        def gruppeId = groupInvitationRepository.findGroupIdByCodeHash(hash).orElse(null)
        def gefundenId = groupInvitationRepository.findByCodeHash(hash).map { it.id }.orElse(null)
        def existiert = groupInvitationRepository.existsByCodeHash(hash)
        def unbekannt = groupInvitationRepository.findGroupIdByCodeHash('ef' * 32)
        def unbekanntExistiert = groupInvitationRepository.existsByCodeHash('ef' * 32)
        LOG.info('Lookup cd… -> Gruppe {}, Einladung {}, exists {}; ef… -> {}, exists {}',
                gruppeId, gefundenId, existiert, unbekannt, unbekanntExistiert)

        then:
        gruppeId == wg.group.id
        gefundenId == einladungId
        existiert
        unbekannt.isEmpty()
        !unbekanntExistiert
    }

    def "revokeOpenByGroupId beendet nur die offene Einladung der Gruppe"() {
        given:
        def wg = fixtures.group()
        def urlaub = fixtures.group()
        def frueher = TestData.REFERENCE_DATE.atStartOfDay().minusDays(3)
        def beendetId = fixtures.groupInvitation(wg, revokedAt: frueher, revokeReason: InvitationRevokeReason.REPLACED).id
        def offenId = fixtures.groupInvitation(wg).id
        def andereId = fixtures.groupInvitation(urlaub).id
        flushAndClear()
        LOG.info('Szenario: Gruppe {} mit beendeter Einladung {} und offener {}, Gruppe {} mit offener {}',
                wg.group.id, beendetId, offenId, urlaub.group.id, andereId)

        when:
        def anzahl = groupInvitationRepository.revokeOpenByGroupId(wg.group.id, BEENDET_AM, InvitationRevokeReason.OWNER_CHANGED)
        flushAndClear()
        def offen = groupInvitationRepository.findById(offenId).get()
        def beendet = groupInvitationRepository.findById(beendetId).get()
        def andere = groupInvitationRepository.findById(andereId).get()
        LOG.info('revokeOpenByGroupId(Gruppe {}) -> {} Zeile(n); offen: {} {}, beendet: {} {}, andere: {}',
                wg.group.id, anzahl, offen.revokedAt, offen.revokeReason, beendet.revokedAt, beendet.revokeReason, andere.revokedAt)

        then:
        anzahl == 1
        offen.revokedAt == BEENDET_AM
        offen.revokeReason == InvitationRevokeReason.OWNER_CHANGED
        beendet.revokedAt == frueher
        beendet.revokeReason == InvitationRevokeReason.REPLACED
        andere.revokedAt == null
    }

    def "deleteByGroupId löscht nur die Einladungen der Gruppe"() {
        given:
        def wg = fixtures.group()
        def urlaub = fixtures.group()
        def beendetId = fixtures.groupInvitation(wg, revokedAt: BEENDET_AM, revokeReason: InvitationRevokeReason.REVOKED).id
        def offenId = fixtures.groupInvitation(wg).id
        def andereId = fixtures.groupInvitation(urlaub).id
        flushAndClear()
        LOG.info('Szenario: Gruppe {} mit Einladungen {} und {}, Gruppe {} mit Einladung {}',
                wg.group.id, beendetId, offenId, urlaub.group.id, andereId)

        when:
        def anzahl = groupInvitationRepository.deleteByGroupId(wg.group.id)
        flushAndClear()
        def verbleibend = [beendetId, offenId, andereId].findAll { groupInvitationRepository.existsById(it) }
        LOG.info('deleteByGroupId(Gruppe {}) -> {} Zeile(n), verbleibend {}', wg.group.id, anzahl, verbleibend)

        then:
        anzahl == 2
        verbleibend == [andereId]
    }

    def "Einladung wird mit allen Feldern gespeichert und gelesen"() {
        given:
        def wg = fixtures.group()
        def erstellt = TestData.REFERENCE_DATE.atTime(14, 30, 15)
        LOG.info('Szenario: Gruppe {}, Owner {}, Einladung erstellt {}', wg.group.id, wg.owner.id, erstellt)

        when:
        def id = fixtures.groupInvitation(wg, codeHash: '12' * 32, codeEncrypted: 'verschluesselt',
                createdAt: erstellt, expiresAt: erstellt.plusDays(7), costShareStart: LocalDate.of(2025, 3, 10)).id
        flushAndClear()
        def gelesen = groupInvitationRepository.findById(id).get()
        LOG.info('Einladung {} gespeichert und gelesen: Gruppe {}, Ersteller {}, erstellt {}, läuft ab {}',
                id, gelesen.groupId, gelesen.createdByUserId, gelesen.createdAt, gelesen.expiresAt)

        then:
        gelesen.groupId == wg.group.id
        gelesen.createdByUserId == wg.owner.id
        gelesen.codeHash == '12' * 32
        gelesen.codeEncrypted == 'verschluesselt'
        gelesen.createdAt == erstellt
        gelesen.expiresAt == erstellt.plusDays(7)
        gelesen.revokedAt == null
        gelesen.revokeReason == null
        gelesen.costShareStart == LocalDate.of(2025, 3, 10)
    }

    def "Spalte cost_share_start (DIV-134): DATE, nullable; ohne Angabe bleibt sie leer"() {
        given:
        def wg = fixtures.group()
        LOG.info('Szenario: Gruppe {}, Einladung ohne costShareStart', wg.group.id)

        when:
        def id = fixtures.groupInvitation(wg).id
        flushAndClear()
        def spalte = jdbcTemplate.queryForMap('''
                select data_type, is_nullable from information_schema.columns
                where table_name = 'group_invitation' and column_name = 'cost_share_start'''')
        def gelesen = groupInvitationRepository.findById(id).get()
        LOG.info('Spalte {} nullable {}; Einladung {} costShareStart {}', spalte.data_type, spalte.is_nullable, id,
                gelesen.costShareStart)

        then:
        spalte.data_type == 'date'
        spalte.is_nullable == 'YES'
        gelesen.costShareStart == null
    }
}
