package com.github.svenfran.budgetapp.budgetappbackend.db

import com.github.svenfran.budgetapp.budgetappbackend.helper.DateUtils
import com.github.svenfran.budgetapp.budgetappbackend.repository.GroupMembershipHistoryRepository
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.IntegrationSpec
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.TestData
import org.slf4j.Logger
import org.slf4j.LoggerFactory
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.dao.DataAccessException
import org.springframework.dao.DataIntegrityViolationException
import org.springframework.jdbc.core.JdbcTemplate

import static java.time.LocalDate.of

/**
 * Partieller Unique-Index uq_group_membership_history_open (DIV-132, Changeset 20261208120000-2): höchstens eine offene
 * Historienzeile je (Gruppe, Nutzer). Prüft den Index im Schema, seine Wirkung und die Abbruchlogik der SQL-Datei.
 *
 * Rollback-Isolation: jdbcTemplate läuft in der Test-Transaktion (dieselbe Verbindung wie der EntityManager). Postgres-DDL
 * ist transaktional, ein im Test gelöschter Index ist nach dem Rollback wieder da. Nach einem erwarteten Datenbankfehler
 * ist die Transaktion abgebrochen: danach keine weiteren Abfragen.
 */
class OpenMembershipUniqueIndexIntegrationSpec extends IntegrationSpec {

    private static final Logger LOG = LoggerFactory.getLogger(OpenMembershipUniqueIndexIntegrationSpec)

    private static final String MIGRATION_SQL = '/db/changelog/release-1.x/sql/20261208120000-2_addOpenMembershipUniqueIndex.sql'

    @Autowired JdbcTemplate jdbcTemplate
    @Autowired GroupMembershipHistoryRepository membershipRepository

    def "Schema: partieller Unique-Index auf (group_id, user_id) für offene Zeilen"() {
        given:
        LOG.info('Szenario: Schema nach allen Liquibase-Changesets')

        when:
        def definition = indexDefinition()
        LOG.info('pg_indexes -> {}', definition)

        then:
        definition.contains('CREATE UNIQUE INDEX uq_group_membership_history_open')
        definition.contains('(group_id, user_id) WHERE (membership_end IS NULL)')
    }

    def "Zweite offene Zeile für dasselbe Paar lehnt die Datenbank ab"() {
        given: "Ben ist Mitglied mit offener Zeile"
        def ben = fixtures.user(name: 'Ben')
        def wg = fixtures.group(members: [ben])
        def (groupId, benId) = [wg.group.id, ben.id]
        flushAndClear()
        LOG.info('Szenario: Gruppe {}, Mitglied Ben {} mit offener Zeile', groupId, benId)

        when:
        LOG.info('membershipRepository.saveAndFlush(zweite offene Zeile Ben), erwartet DataIntegrityViolationException')
        membershipRepository.saveAndFlush(TestData.membership(userId: benId, groupId: groupId,
                membershipStart: DateUtils.toDate(of(2025, 6, 1))))

        then:
        def e = thrown(DataIntegrityViolationException)
        e.mostSpecificCause.message.contains('uq_group_membership_history_open')
    }

    def "Offene Zeile nach einer beendeten für dasselbe Paar ist erlaubt"() {
        given: "Ben war Mitglied bis 2025-01-31"
        def ben = fixtures.user(name: 'Ben')
        def wg = fixtures.group(members: [ben], memberUntil: of(2025, 1, 31))
        def (groupId, benId) = [wg.group.id, ben.id]
        flushAndClear()
        LOG.info('Szenario: Gruppe {}, Ben {} mit beendeter Zeile bis 2025-01-31', groupId, benId)

        when:
        membershipRepository.saveAndFlush(TestData.membership(userId: benId, groupId: groupId,
                membershipStart: DateUtils.toDate(of(2025, 6, 1))))
        flushAndClear()
        def zeilen = membershipRepository.findByGroupIdAndUserId(groupId, benId)
                .collect { it.membershipEnd == null ? 'offen' : 'beendet' }.sort()
        LOG.info('membershipRepository.saveAndFlush(neue offene Zeile Ben) -> Bens Zeilen {}', zeilen)

        then:
        zeilen == ['beendet', 'offen']
    }

    def "Migrations-SQL legt den Index an, wenn keine doppelten offenen Zeilen existieren"() {
        given: "Gruppe mit offener und beendeter Zeile, Index entfernt (Zustand vor dem Changeset)"
        def ben = fixtures.user(name: 'Ben')
        def wg = fixtures.group(members: [ben])
        fixtures.membership(wg, ben, membershipStart: DateUtils.toDate(of(2024, 1, 1)),
                membershipEnd: DateUtils.toDate(of(2024, 3, 31)))
        flushAndClear()
        jdbcTemplate.execute('DROP INDEX uq_group_membership_history_open')
        def vorher = indexDefinition()
        LOG.info('Szenario: Gruppe {}, Ben {} offen und beendet; Index vor der Migration {}', wg.group.id, ben.id, vorher)

        when:
        migriere()
        def nachher = indexDefinition()
        LOG.info('Migration -> Index {}', nachher)

        then:
        vorher == null
        nachher.contains('(group_id, user_id) WHERE (membership_end IS NULL)')
    }

    def "Migrations-SQL bricht bei doppelten offenen Zeilen mit den betroffenen Paaren ab"() {
        given: "Index entfernt, Ben bekommt eine zweite offene Zeile"
        def ben = fixtures.user(name: 'Ben')
        def wg = fixtures.group(members: [ben])
        def (groupId, benId) = [wg.group.id, ben.id]
        flushAndClear()
        jdbcTemplate.execute('DROP INDEX uq_group_membership_history_open')
        fixtures.membership(wg, ben, membershipStart: DateUtils.toDate(of(2025, 6, 1)))
        flushAndClear()
        LOG.info('Szenario: Gruppe {}, Ben {} mit zwei offenen Zeilen, Index entfernt', groupId, benId)

        when:
        LOG.info('Migration, erwartet Abbruch mit "1 (Gruppe, Nutzer)-Paare mit mehr als einer offenen Historienzeile: {}:{}"',
                groupId, benId)
        migriere()

        then:
        def e = thrown(DataAccessException)
        e.mostSpecificCause.message.contains("1 (Gruppe, Nutzer)-Paare mit mehr als einer offenen Historienzeile: $groupId:$benId")
    }

    private void migriere() {
        jdbcTemplate.execute(getClass().getResource(MIGRATION_SQL).getText('UTF-8'))
    }

    private String indexDefinition() {
        jdbcTemplate.queryForList("select indexdef from pg_indexes where schemaname = current_schema() " +
                "and indexname = 'uq_group_membership_history_open'", String)[0]
    }
}
