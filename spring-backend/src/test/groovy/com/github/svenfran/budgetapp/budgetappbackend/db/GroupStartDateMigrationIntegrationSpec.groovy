package com.github.svenfran.budgetapp.budgetappbackend.db

import com.github.svenfran.budgetapp.budgetappbackend.entity.User
import com.github.svenfran.budgetapp.budgetappbackend.helper.DateUtils
import com.github.svenfran.budgetapp.budgetappbackend.service.SpendingsOverviewService
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.DatabaseCleaner
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.Fixtures.GroupScenario
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.IntegrationSpec
import org.slf4j.Logger
import org.slf4j.LoggerFactory
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.dao.DataAccessException
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.transaction.PlatformTransactionManager
import org.springframework.transaction.annotation.Propagation
import org.springframework.transaction.annotation.Transactional
import org.springframework.transaction.support.TransactionTemplate

import java.time.LocalDate

import static java.time.LocalDate.of

/**
 * Backfill der DIV-132-Migration (Changeset 20261208120000-1): group_details.start_date = frühester Tag aus
 * date_created, Mitgliedschaftsbeginn und Kaufdatum; group_membership_history.created_at = membership_start. Die
 * Testdatenbank hat das Changeset beim Start auf leeren Tabellen ausgeführt; hier wird der Zustand davor nachgebaut
 * (Platzhalter in den neuen Spalten, feste date_created) und dieselbe SQL-Datei erneut ausgeführt.
 *
 * - Commit-abhängig: Die Abbruchprüfungen im SQL zählen global, daher leere Datenbank vor jedem Feature (truncateAll).
 * - Die Datei ist ein einziger DO-Block und wird als Ganzes ausgeführt (keine Semikolon-Aufteilung).
 * - Nach einem erwarteten Abbruch wird mit neuen Abfragen geprüft, dass nichts geschrieben wurde.
 * - date_created ist seit Changeset 20261208120000-3 NOT NULL. Der NULL-Fall des Backfills bleibt geprüft, weil die
 *   Bedingung im SQL bleibt: Das Feature hebt den Constraint in einer eigenen Transaktion auf, die mit dem Abbruch
 *   zurückgerollt wird (Postgres-DDL ist transaktional).
 */
@Transactional(propagation = Propagation.NOT_SUPPORTED)
class GroupStartDateMigrationIntegrationSpec extends IntegrationSpec {

    private static final Logger LOG = LoggerFactory.getLogger(GroupStartDateMigrationIntegrationSpec)

    private static final String MIGRATION_SQL =
            '/db/changelog/release-1.x/sql/20261208120000-1_backfillGroupStartDateAndMembershipCreatedAt.sql'

    /** Wert in start_date/created_at vor der Migration; die Migration muss ihn ersetzen. */
    private static final String PLATZHALTER = '1900-01-01'

    @Autowired JdbcTemplate jdbcTemplate
    @Autowired DatabaseCleaner databaseCleaner
    @Autowired SpendingsOverviewService spendingsOverviewService
    @Autowired PlatformTransactionManager transactionManager

    def setup() {
        databaseCleaner.truncateAll()
    }

    def "#fall: start_date ist #erwartet, created_at jeder Historienzeile = membership_start"() {
        given: "Anna ist Owner seit 2025-02-01; Gruppe, Historie und Cart laut Tabelle"
        def anna = fixtures.user(name: 'Anna')
        def ben = fixtures.user(name: 'Ben')
        def wg = fixtures.group(owner: anna, memberSince: of(2025, 2, 1))
        def groupId = wg.group.id
        if (!mitHistorie) jdbcTemplate.update('delete from group_membership_history where group_id = ?', groupId)
        if (benZeile) fixtures.membership(wg, ben, membershipStart: DateUtils.toDate(benZeile[0] as LocalDate),
                membershipEnd: DateUtils.toDate(benZeile[1] as LocalDate))
        if (cart) einkauf(wg, cart[0] as LocalDate, cart[1] as String, ben)
        jdbcTemplate.update('update group_details set date_created = cast(? as timestamp) where id = ?', dateCreated, groupId)
        vorherZustand()
        LOG.info('Szenario: Gruppe {} (Owner Anna {}), date_created {}, Owner-Historie {}, Ben {} {}, Cart {}; Platzhalter {}',
                groupId, anna.id, dateCreated, mitHistorie, ben.id, benZeile, cart, PLATZHALTER)

        when:
        migriere()
        def startDate = startDate(groupId)
        def zeilen = jdbcTemplate.queryForList(
                'select id, membership_start, created_at from group_membership_history where group_id = ? order by id', groupId)
                .collect { [it.id, it.membership_start, it.created_at] }
        LOG.info('Migration -> Gruppe {}: start_date {}; Historie [id, membership_start, created_at] {}', groupId, startDate, zeilen)

        then:
        startDate == erwartet
        zeilen.size() == (mitHistorie ? 1 : 0) + (benZeile ? 1 : 0)
        zeilen.every { it[2] == it[1] }

        where:
        fall                                           | dateCreated           | mitHistorie | benZeile                          | cart                                 || erwartet
        'Cart vor frühester Mitgliedschaft'            | '2025-03-01 10:00:00' | true        | null                              | [of(2025, 1, 10), 'normal']          || of(2025, 1, 10)
        'Ausgleichszahlung als frühestes Datum'        | '2025-03-01 10:00:00' | true        | null                              | [of(2025, 1, 10), 'Ausgleichszahlung'] || of(2025, 1, 10)
        'gelöschter Cart als frühestes Datum'          | '2025-03-01 10:00:00' | true        | null                              | [of(2025, 1, 10), 'gelöscht']        || of(2025, 1, 10)
        'Gruppe ohne Historie mit Cart'                | '2025-03-01 10:00:00' | false       | null                              | [of(2025, 2, 20), 'normal']          || of(2025, 2, 20)
        'Gruppe ohne Historie und Carts'               | '2025-03-01 10:00:00' | false       | null                              | null                                 || of(2025, 3, 1)
        'beendete Mitgliedschaft vor date_created'     | '2025-03-01 10:00:00' | true        | [of(2024, 11, 5), of(2025, 1, 31)] | null                                || of(2024, 11, 5)
        'date_created frühestes (spät am Abend)'       | '2025-01-05 23:30:00' | true        | null                              | [of(2025, 2, 10), 'normal']          || of(2025, 1, 5)
    }

    def "Salden und Anteile sind vor und nach der Migration gleich (AK7)"() {
        given: "Anna Owner seit 2025-01-01, Ben 2025-01-01 bis 2025-03-31 (ausgetreten), Cleo ab 2025-03-01"
        def anna = fixtures.user(name: 'Anna')
        def ben = fixtures.user(name: 'Ben')
        def cleo = fixtures.user(name: 'Cleo')
        def wg = fixtures.group(owner: anna, members: [cleo], memberSince: of(2025, 1, 1))
        jdbcTemplate.update('update group_membership_history set membership_start = ? where group_id = ? and user_id = ?',
                DateUtils.toDate(of(2025, 3, 1)), wg.group.id, cleo.id)
        fixtures.membership(wg, ben, membershipStart: DateUtils.toDate(of(2025, 1, 1)),
                membershipEnd: DateUtils.toDate(of(2025, 3, 31)))
        and: "Anna 90 nur mit Ben, Ben 60 mit allen dreien, Cleo 30 nach Bens Austritt"
        fixtures.cart(wg, user: anna, amount: 90d, datePurchased: DateUtils.toDate(of(2025, 2, 1)))
        fixtures.cart(wg, user: ben, amount: 60d, datePurchased: DateUtils.toDate(of(2025, 3, 15)))
        fixtures.cart(wg, user: cleo, amount: 30d, datePurchased: DateUtils.toDate(of(2025, 5, 1)))
        def (annaId, benId, cleoId) = [anna.id, ben.id, cleo.id]
        vorherZustand()
        def vorher = salden(wg, anna)
        LOG.info('Szenario: Gruppe {}, Anna {}, Ben {}, Cleo {}; Einkäufe 90/60/30; vor der Migration [Summe, Saldo] {}',
                wg.group.id, annaId, benId, cleoId, vorher)

        when:
        migriere()
        def nachher = salden(wg, anna)
        LOG.info('Migration -> start_date {}; nach der Migration [Summe, Saldo] {}', startDate(wg.group.id), nachher)

        then: "Anteile Anna 45+20+15, Ben 45+20, Cleo 20+15"
        nachher == vorher
        nachher == [(annaId): [90d, 10d], (benId): [60d, -5d], (cleoId): [30d, -5d]]
        nachher.values()*.getAt(1).sum() == 0d
    }

    def "#fall: Migration bricht ab und schreibt nichts"() {
        given: "eine gültige Gruppe und eine Gruppe mit dem Fehler laut Tabelle"
        def anna = fixtures.user(name: 'Anna')
        def gueltig = fixtures.group(owner: anna)
        def kaputt = fixtures.group(owner: fixtures.user(name: 'Ben'))
        def (gueltigId, kaputtId) = [gueltig.group.id, kaputt.group.id]
        vorherZustand()
        fehler.call(jdbcTemplate, kaputtId, anna.id)
        LOG.info('Szenario: gültige Gruppe {}, Gruppe {} mit Fehler "{}"', gueltigId, kaputtId, fall)

        when:
        LOG.info('Migration, erwartet Abbruch mit "{}"', meldung)
        migriere()

        then:
        def e = thrown(DataAccessException)
        e.mostSpecificCause.message.contains(meldung)

        and: "aus neuen Abfragen: Platzhalter unverändert"
        startDate(gueltigId).toString() == PLATZHALTER
        jdbcTemplate.queryForList('select created_at from group_membership_history where group_id = ?', gueltigId)
                .every { it.created_at.toString().startsWith(PLATZHALTER) }

        where:
        fall                                     | meldung                                   | fehler
        'date_created in der Zukunft'            | '1 Gruppen ohne gültigen Gruppenbeginn'   | { JdbcTemplate jdbc, Long groupId, Long userId ->
            jdbc.update('delete from group_membership_history where group_id = ?', groupId)
            jdbc.update("update group_details set date_created = timestamp '2999-01-01 00:00:00' where id = ?", groupId) }
        'Historienzeile ohne membership_start'   | '1 Historienzeilen ohne membership_start' | { JdbcTemplate jdbc, Long groupId, Long userId ->
            jdbc.update("insert into group_membership_history (group_id, user_id, type, membership_start, created_at) " +
                    "values (?, ?, 'MEMBER', null, timestamp '$PLATZHALTER 00:00:00')", groupId, userId) }
    }

    def "date_created NULL ohne Historie und Carts (nur ohne NOT NULL möglich): Migration bricht ab, Constraint bleibt"() {
        given: "eine gültige Gruppe und eine Gruppe, die im Abbruchfall ihre Historie verliert und date_created NULL bekommt"
        def gueltig = fixtures.group(owner: fixtures.user(name: 'Anna'))
        def kaputt = fixtures.group(owner: fixtures.user(name: 'Ben'))
        def (gueltigId, kaputtId) = [gueltig.group.id, kaputt.group.id]
        vorherZustand()
        LOG.info('Szenario: gültige Gruppe {}, Gruppe {} bekommt in der Transaktion date_created NULL ohne Historie', gueltigId, kaputtId)

        when:
        LOG.info('Transaktion: date_created DROP NOT NULL, Gruppe {} vorbereiten, Migration; erwartet Abbruch mit ' +
                '"1 Gruppen ohne gültigen Gruppenbeginn" und Rollback', kaputtId)
        new TransactionTemplate(transactionManager).executeWithoutResult {
            jdbcTemplate.execute('alter table group_details alter column date_created drop not null')
            jdbcTemplate.update('delete from group_membership_history where group_id = ?', kaputtId)
            jdbcTemplate.update('update group_details set date_created = null where id = ?', kaputtId)
            migriere()
        }

        then:
        def e = thrown(DataAccessException)
        e.mostSpecificCause.message.contains('1 Gruppen ohne gültigen Gruppenbeginn')

        and: "aus neuen Abfragen: Constraint wieder da, keine NULL-Zeile, Historie und Platzhalter unverändert"
        dateCreatedNullable() == 'NO'
        jdbcTemplate.queryForObject('select count(*) from group_details where date_created is null', Long) == 0L
        jdbcTemplate.queryForObject('select count(*) from group_membership_history where group_id = ?', Long, kaputtId) == 1L
        startDate(gueltigId).toString() == PLATZHALTER
        startDate(kaputtId).toString() == PLATZHALTER
    }

    def "Schema: start_date DATE NOT NULL, created_at NOT NULL mit Kommentar, date_created NOT NULL"() {
        given:
        LOG.info('Szenario: Schema nach allen Liquibase-Changesets')

        when:
        def spalten = jdbcTemplate.queryForList("select table_name, column_name, data_type, is_nullable from information_schema.columns " +
                "where table_schema = current_schema() and ((table_name = 'group_details' and column_name = 'start_date') " +
                "or (table_name = 'group_membership_history' and column_name = 'created_at')) order by table_name")
                .collect { [it.table_name, it.column_name, it.data_type, it.is_nullable] }
        def kommentar = jdbcTemplate.queryForObject("select col_description('group_membership_history'::regclass, " +
                "(select ordinal_position from information_schema.columns where table_schema = current_schema() " +
                "and table_name = 'group_membership_history' and column_name = 'created_at')::int)", String)
        def dateCreated = dateCreatedNullable()
        LOG.info('information_schema -> {}; Kommentar created_at "{}"; group_details.date_created is_nullable {}', spalten,
                kommentar, dateCreated)

        then:
        spalten == [['group_details', 'start_date', 'date', 'NO'],
                    ['group_membership_history', 'created_at', 'timestamp without time zone', 'NO']]
        kommentar.startsWith('Technischer Erstellzeitpunkt der Zeile (DIV-132)')
        dateCreated == 'NO'
    }

    /** Zustand vor der Migration: neue Spalten mit Platzhalter (NOT NULL lässt kein NULL zu). */
    private void vorherZustand() {
        jdbcTemplate.update("update group_details set start_date = date '$PLATZHALTER'")
        jdbcTemplate.update("update group_membership_history set created_at = timestamp '$PLATZHALTER 00:00:00'")
    }

    private void migriere() {
        jdbcTemplate.execute(getClass().getResource(MIGRATION_SQL).getText('UTF-8'))
    }

    private String dateCreatedNullable() {
        jdbcTemplate.queryForObject("select is_nullable from information_schema.columns where table_schema = current_schema() " +
                "and table_name = 'group_details' and column_name = 'date_created'", String)
    }

    private LocalDate startDate(Long groupId) {
        jdbcTemplate.queryForObject('select start_date from group_details where id = ?', LocalDate, groupId)
    }

    /**
     * Einkauf des Owners; art 'Ausgleichszahlung' verknüpft ihn mit einem Settlement an den Empfänger, 'gelöscht' setzt
     * is_deleted.
     */
    private void einkauf(GroupScenario wg, LocalDate tag, String art, User empfaenger) {
        def einkauf = fixtures.cart(wg, amount: 20d, datePurchased: DateUtils.toDate(tag), deleted: art == 'gelöscht')
        if (art == 'Ausgleichszahlung') {
            def settlementId = jdbcTemplate.queryForObject('insert into settlement (group_id, payer_id, receiver_id, amount, ' +
                    'date_purchased) values (?, ?, ?, 20, ?) returning id', Long, wg.group.id, wg.owner.id, empfaenger.id, tag)
            jdbcTemplate.update('update cart set settlement_id = ? where id = ?', settlementId, einkauf.id)
        }
    }

    /** Je Nutzer [Summe der eigenen Einkäufe, Saldo] über alle Jahre, in einer eigenen Lese-Transaktion. */
    private Map<Long, List<Double>> salden(GroupScenario wg, User betrachter) {
        loginAs(betrachter)
        new TransactionTemplate(transactionManager).execute {
            spendingsOverviewService.getSpendingsForGroupAndAllYears(wg.group.id)
                    .spendingsTotalYear.spendingsTotalUser.collectEntries { [it.userId, [it.sum, it.diff]] }
        } as Map<Long, List<Double>>
    }
}
