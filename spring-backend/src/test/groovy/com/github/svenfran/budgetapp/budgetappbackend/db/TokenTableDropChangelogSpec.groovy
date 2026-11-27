package com.github.svenfran.budgetapp.budgetappbackend.db

import liquibase.change.core.CreateTableChange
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
 * fehlenden Datei. DIV-121: dasselbe für die Tabelle password_reset_code, die nach dem Drop folgt.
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

    def "#master bindet die Tabelle password_reset_code (DIV-121) als letzten Changeset nach dem Drop ein"() {
        when:
        def changeSets = parse(master).changeSets
        def letzter = changeSets.last()
        def ids = changeSets*.id

        then:
        letzter.id == '20261127120000-1'
        letzter.author == 'sven'
        letzter.filePath == 'db/changelog/release-1.x/20261127120000-1_createPasswordResetCodeTable.xml'
        ids.indexOf('20261126120000-1') < ids.indexOf('20261127120000-1')
        letzter.changes.any { it instanceof CreateTableChange && it.tableName == 'password_reset_code' }

        where:
        master << ['db/changelog/db.changelog-master.xml', 'db/changelog/db.changelog-master-prod.xml']
    }

    private static DatabaseChangeLog parse(String master) {
        def accessor = new ClassLoaderResourceAccessor()
        ChangeLogParserFactory.instance.getParser(master, accessor).parse(master, new ChangeLogParameters(), accessor)
    }
}
