package com.github.svenfran.budgetapp.budgetappbackend.db

import liquibase.change.core.AddColumnChange
import liquibase.change.core.AddNotNullConstraintChange
import liquibase.change.core.CreateTableChange
import liquibase.change.core.SQLFileChange
import liquibase.change.core.DropTableChange
import liquibase.changelog.ChangeLogParameters
import liquibase.changelog.DatabaseChangeLog
import liquibase.parser.ChangeLogParserFactory
import liquibase.resource.ClassLoaderResourceAccessor
import spock.lang.Specification

/**
 * DIV-122: Der Drop der Tabelle token muss in beiden Master-Changelogs mit identischem Pfad eingebunden sein. Prod nutzt
 * einen eigenen Master, den weder die Test- noch die Dev-Läufe ausführen; ein falscher Include-Pfad fiele sonst erst
 * beim Prod-Start auf. Der Parser löst alle Includes über den Classpath auf (ohne Datenbank) und scheitert an einer
 * fehlenden Datei. DIV-121: dasselbe für die Tabelle password_reset_code, die nach dem Drop folgt; DIV-125: dasselbe
 * für die Tabelle group_invitation; DIV-132: dasselbe für start_date/created_at, den Unique-Index und date_created NOT NULL;
 * DIV-134: dasselbe für group_invitation.cost_share_start (derzeit letzter Changeset).
 */
class TokenTableDropChangelogSpec extends Specification {

    def "#master bindet den Drop der Tabelle token ein"() {
        when:
        def changeSet = parse(master).changeSets.find { it.id == '20261126120000-1' }
        def changes = changeSet?.changes

        then:
        changeSet != null
        changeSet.author == 'sven'
        changeSet.filePath == 'db/changelog/release-1.x/20261126120000-1_dropTokenTable.xml'
        changes.size() == 1
        changes[0] instanceof DropTableChange
        (changes[0] as DropTableChange).tableName == 'token'

        where:
        master << ['db/changelog/db.changelog-master.xml', 'db/changelog/db.changelog-master-prod.xml']
    }

    def "#master bindet die Tabelle password_reset_code (DIV-121) nach dem Drop ein"() {
        when:
        def changeSets = parse(master).changeSets
        def reset = changeSets.find { it.id == '20261127120000-1' }
        def ids = changeSets*.id

        then:
        reset != null
        reset.author == 'sven'
        reset.filePath == 'db/changelog/release-1.x/20261127120000-1_createPasswordResetCodeTable.xml'
        ids.indexOf('20261126120000-1') < ids.indexOf('20261127120000-1')
        reset.changes.any { it instanceof CreateTableChange && it.tableName == 'password_reset_code' }

        where:
        master << ['db/changelog/db.changelog-master.xml', 'db/changelog/db.changelog-master-prod.xml']
    }

    def "#master bindet die Tabelle group_invitation (DIV-125) nach password_reset_code ein"() {
        when:
        def changeSets = parse(master).changeSets
        def einladung = changeSets.find { it.id == '20261202120000-1' }
        def ids = changeSets*.id

        then:
        einladung != null
        einladung.author == 'sven'
        einladung.filePath == 'db/changelog/release-1.x/20261202120000-1_createGroupInvitationTable.xml'
        ids.indexOf('20261127120000-1') < ids.indexOf('20261202120000-1')
        einladung.changes.any { it instanceof CreateTableChange && it.tableName == 'group_invitation' }

        where:
        master << ['db/changelog/db.changelog-master.xml', 'db/changelog/db.changelog-master-prod.xml']
    }

    def "#master bindet start_date/created_at (DIV-132) nach group_invitation ein, dann den Unique-Index und date_created NOT NULL"() {
        when:
        def changeSets = parse(master).changeSets
        def spalten = changeSets.find { it.id == '20261208120000-1' }
        def index = changeSets.find { it.id == '20261208120000-2' }
        def letzter = changeSets.find { it.id == '20261208120000-3' }
        def ids = changeSets*.id

        then:
        spalten != null
        spalten.author == 'sven'
        spalten.filePath == 'db/changelog/release-1.x/20261208120000-1_addGroupStartDateAndMembershipCreatedAt.xml'
        ids.indexOf('20261202120000-1') < ids.indexOf('20261208120000-1')
        spalten.changes.findAll { it instanceof AddColumnChange }*.tableName == ['group_details', 'group_membership_history']
        spalten.changes.any { it instanceof SQLFileChange &&
                it.path == 'db/changelog/release-1.x/sql/20261208120000-1_backfillGroupStartDateAndMembershipCreatedAt.sql' }

        and:
        index != null
        index.author == 'sven'
        index.filePath == 'db/changelog/release-1.x/20261208120000-2_addOpenMembershipUniqueIndex.xml'
        ids.indexOf('20261208120000-1') < ids.indexOf('20261208120000-2')
        index.changes.any { it instanceof SQLFileChange &&
                it.path == 'db/changelog/release-1.x/sql/20261208120000-2_addOpenMembershipUniqueIndex.sql' }

        and:
        letzter != null
        letzter.author == 'sven'
        letzter.filePath == 'db/changelog/release-1.x/20261208120000-3_groupDateCreatedNotNull.xml'
        ids.indexOf('20261208120000-2') < ids.indexOf('20261208120000-3')
        letzter.changes.collect { it instanceof AddNotNullConstraintChange ? [it.tableName, it.columnName] : null } ==
                [['group_details', 'date_created']]

        where:
        master << ['db/changelog/db.changelog-master.xml', 'db/changelog/db.changelog-master-prod.xml']
    }

    def "#master bindet cost_share_start (DIV-134) nach date_created NOT NULL als letzten Changeset ein"() {
        when:
        def changeSets = parse(master).changeSets
        def letzter = changeSets.last()
        def ids = changeSets*.id

        then:
        letzter.id == '20261213120000-1'
        letzter.author == 'sven'
        letzter.filePath == 'db/changelog/release-1.x/20261213120000-1_addInvitationCostShareStart.xml'
        ids.indexOf('20261208120000-3') < ids.indexOf('20261213120000-1')
        letzter.changes.findAll { it instanceof AddColumnChange }
                .collect { [it.tableName, it.columns*.name, it.columns*.type] } ==
                [['group_invitation', ['cost_share_start'], ['DATE']]]

        where:
        master << ['db/changelog/db.changelog-master.xml', 'db/changelog/db.changelog-master-prod.xml']
    }

    private static DatabaseChangeLog parse(String master) {
        def accessor = new ClassLoaderResourceAccessor()
        ChangeLogParserFactory.instance.getParser(master, accessor).parse(master, new ChangeLogParameters(), accessor)
    }
}
