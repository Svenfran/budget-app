package com.github.svenfran.budgetapp.budgetappbackend.service

import com.github.svenfran.budgetapp.budgetappbackend.constants.SupportedCurrency
import com.github.svenfran.budgetapp.budgetappbackend.constants.TypeEnum
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.GroupNotFoundException
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.NotOwnerOrMemberOfGroupException
import com.github.svenfran.budgetapp.budgetappbackend.helper.DateUtils
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.Fixtures.GroupScenario
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.IntegrationSpec
import org.slf4j.Logger
import org.slf4j.LoggerFactory
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.context.i18n.LocaleContextHolder

import java.time.LocalDate

import static java.time.LocalDate.of

/**
 * Ausgabenexport (DIV-68): Datenaufbereitung und Gruppenauswahl über ExportService.loadExportData. Die Formate (XLSX,
 * CSV) prüfen die Writer-Specs; hier geht es um Berechtigung, Gruppenauswahl und die fachlichen Zeilen.
 *
 * - Ohne Request liest der Translator die JVM-Locale: Features mit übersetztem Text setzen Locale.GERMAN und setzen
 *   sie im cleanup:-Block zurück.
 * - Bedingungen enthalten nur IDs und Zeilenwerte (Records), keine Entities.
 */
class ExportServiceIntegrationSpec extends IntegrationSpec {

    private static final Logger LOG = LoggerFactory.getLogger(ExportServiceIntegrationSpec)
    private static final LocalDate SEIT = of(2024, 1, 1)

    @Autowired ExportService exportService

    def "Einzelgruppe: alle Carts inkl. Ausgleichszahlung und gelöschtem Nutzer, absteigend nach Kaufdatum, mit vollständiger Historie"() {
        given:
        LocaleContextHolder.setLocale(Locale.GERMAN)
        def anna = fixtures.user(name: 'Anna')
        def ben = fixtures.user(name: 'Ben')
        def geloescht = fixtures.user(name: 'DELETED')
        def wg = fixtures.group(owner: anna, members: [ben, geloescht], memberSince: SEIT)
        def cleo = fixtures.user(name: 'Cleo')
        fixtures.membership(wg, cleo, membershipStart: DateUtils.toDate(SEIT), membershipEnd: DateUtils.toDate(of(2024, 6, 30)))
        einkauf(wg, anna, 'Pizza', 30d, of(2025, 3, 1))
        einkauf(wg, ben, 'Ausgleich an Anna', 20d, of(2025, 5, 1))
        einkauf(wg, anna, 'Ausgleich von Ben', -20d, of(2025, 5, 1))
        einkauf(wg, geloescht, 'Kino', 12d, of(2024, 2, 1))
        flushAndClear()
        loginAs(anna)
        def gid = wg.group.id
        LOG.info('Szenario: Locale de, Gruppe {} "{}", Owner Anna {}, Mitglieder Ben {}, gelöschter Nutzer {}, Cleo {} ' +
                '(Mitgliedschaft bis 30.06.2024); 4 Carts inkl. Ausgleich +20/-20', gid, wg.group.name, anna.id, ben.id,
                geloescht.id, cleo.id)

        when:
        def result = exportService.loadExportData(gid)
        def export = result[0]
        LOG.info('exportService.loadExportData({}) -> {} Gruppe(n), {} Carts {}, {} Mitgliedschaften {}', gid, result.size(),
                export.carts().size(), export.carts()*.title(), export.memberships().size(), export.memberships()*.userName())

        then:
        result*.groupId() == [gid]
        export.groupName() == wg.group.name

        and: "Carts absteigend nach Kaufdatum, Ausgleichszahlung mit negativem Betrag, gelöschter Nutzer übersetzt"
        export.carts()*.datePurchased() == [of(2025, 5, 1), of(2025, 5, 1), of(2025, 3, 1), of(2024, 2, 1)]
        export.carts()*.amount() as Set == [20d, -20d, 30d, 12d] as Set
        def kino = export.carts().find { it.title() == 'Kino' }
        kino.userName() == 'Nutzer gelöscht'
        kino.category() == wg.category.name
        kino.groupName() == wg.group.name
        kino.description() == 'Wocheneinkauf'

        and: "Historie vollständig, beendete Mitgliedschaft mit Enddatum, offene ohne"
        export.memberships().size() == 4
        def cleoRow = export.memberships().find { it.userName() == 'Cleo' }
        cleoRow.start() == SEIT
        cleoRow.end() == of(2024, 6, 30)
        def annaRow = export.memberships().find { it.userName() == 'Anna' }
        annaRow.end() == null
        annaRow.type() == TypeEnum.OWNER.toString()
        export.memberships()*.userName() as Set == ['Anna', 'Ben', 'Nutzer gelöscht', 'Cleo'] as Set

        cleanup:
        LocaleContextHolder.resetLocaleContext()
    }

    def "DIV-74: Settlement-Kategorie erscheint in der Export-Sprache #locale, andere Kategorien mit gespeichertem Namen"() {
        given: "Settlement-Kategorie unter deutschem Namen angelegt, eine normale Kategorie heißt ebenfalls 'Ausgleichszahlung'"
        def anna = fixtures.user(name: 'Anna')
        def wg = fixtures.group(owner: anna, memberSince: SEIT)
        def settlementKategorie = fixtures.category(wg, name: 'Ausgleichszahlung', settlement: true)
        def namensgleich = fixtures.category(wg, name: 'Ausgleichszahlung')
        fixtures.cart(wg, user: anna, title: 'Zahlung', amount: 20d, category: settlementKategorie,
                datePurchased: DateUtils.toDate(of(2025, 5, 1)))
        fixtures.cart(wg, user: anna, title: 'Normal', amount: 5d, category: namensgleich,
                datePurchased: DateUtils.toDate(of(2025, 5, 2)))
        flushAndClear()
        LocaleContextHolder.setLocale(locale)
        loginAs(anna)
        def gid = wg.group.id
        LOG.info('Szenario: Locale {}, Gruppe {}, Settlement-Kategorie {} und normale Kategorie {} (beide "Ausgleichszahlung")',
                locale, gid, settlementKategorie.id, namensgleich.id)

        when:
        def carts = exportService.loadExportData(gid)[0].carts()
        LOG.info('exportService.loadExportData({}) -> Kategorien {}', gid, carts.collect { [it.title(), it.category()] })

        then:
        carts.find { it.title() == 'Zahlung' }.category() == erwartet
        carts.find { it.title() == 'Normal' }.category() == 'Ausgleichszahlung'

        cleanup:
        LocaleContextHolder.resetLocaleContext()

        where:
        locale           || erwartet
        Locale.GERMAN    || 'Ausgleichszahlung'
        Locale.ENGLISH   || 'Repayment'
        new Locale('es') || 'Repago'
    }

    def "Alle Gruppen: nur Gruppen des Nutzers, jede genau einmal, nach ID sortiert; fremde und verlassene Gruppen fehlen"() {
        given:
        def anna = fixtures.user(name: 'Anna')
        def haushalt = fixtures.group(owner: anna, members: [anna, fixtures.user(name: 'Ben')], memberSince: SEIT)
        def urlaub = fixtures.group(members: [anna], memberSince: SEIT)
        def fremd = fixtures.group(memberSince: SEIT)
        def frueher = fixtures.group(memberSince: SEIT)
        fixtures.membership(frueher, anna, membershipStart: DateUtils.toDate(SEIT), membershipEnd: DateUtils.toDate(of(2025, 1, 31)))
        einkauf(haushalt, anna, 'Pizza', 30d, of(2025, 3, 1))
        einkauf(urlaub, anna, 'Hotel', 300d, of(2025, 8, 1))
        einkauf(fremd, fremd.owner, 'Fremd', 99d, of(2025, 8, 1))
        einkauf(frueher, anna, 'Früher', 50d, of(2025, 1, 10))
        flushAndClear()
        loginAs(anna)
        def (haushaltId, urlaubId, fremdId, frueherId) = [haushalt.group.id, urlaub.group.id, fremd.group.id, frueher.group.id]
        LOG.info('Szenario: Anna {}; Haushalt {} (Owner und Mitglied), Urlaub {} (Mitglied), fremd {}, früher {} (entfernt)',
                anna.id, haushaltId, urlaubId, fremdId, frueherId)

        when:
        def result = exportService.loadExportData(null)
        LOG.info('exportService.loadExportData(null) -> Gruppen {}, Carts {}', result*.groupId(), result.collect { it.carts()*.title() })

        then:
        result*.groupId() == [haushaltId, urlaubId]
        result.collect { it.carts()*.title() } == [['Pizza'], ['Hotel']]
    }

    def "Nicht-Mitglied mit groupId einer fremden Gruppe erhält NotOwnerOrMemberOfGroupException"() {
        given:
        def anna = fixtures.user(name: 'Anna')
        def fremd = fixtures.group(memberSince: SEIT)
        flushAndClear()
        loginAs(anna)
        def fremdId = fremd.group.id
        LOG.info('Szenario: Anna {} ist nicht in Gruppe {} (Owner {})', anna.id, fremdId, fremd.owner.id)

        when:
        LOG.info('exportService.loadExportData({}) als User {}, erwartet NotOwnerOrMemberOfGroupException', fremdId, anna.id)
        exportService.loadExportData(fremdId)

        then:
        thrown(NotOwnerOrMemberOfGroupException)
    }

    def "Unbekannte groupId ergibt GroupNotFoundException"() {
        given:
        def anna = fixtures.user(name: 'Anna')
        flushAndClear()
        loginAs(anna)
        def unbekannt = Long.MAX_VALUE
        LOG.info('Szenario: Anna {}, Gruppe {} existiert nicht', anna.id, unbekannt)

        when:
        LOG.info('exportService.loadExportData({}), erwartet GroupNotFoundException', unbekannt)
        exportService.loadExportData(unbekannt)

        then:
        thrown(GroupNotFoundException)
    }

    def "Nutzer ohne Gruppen erhält bei Alle Gruppen eine leere Liste"() {
        given:
        def anna = fixtures.user(name: 'Anna')
        flushAndClear()
        loginAs(anna)
        LOG.info('Szenario: Anna {} ohne Gruppen', anna.id)

        when:
        def result = exportService.loadExportData(null)
        LOG.info('exportService.loadExportData(null) -> {} Gruppen', result.size())

        then:
        result.isEmpty()
    }

    def "Alle Gruppen mit EUR- und USD-Gruppe: jede Zeile trägt die Währung ihrer Gruppe, Beträge unverändert (DIV-77)"() {
        given:
        def anna = fixtures.user(name: 'Anna')
        def haushalt = fixtures.group(owner: anna, memberSince: SEIT)
        def urlaub = fixtures.group(owner: anna, memberSince: SEIT)
        einkauf(haushalt, anna, 'Pizza', 30d, of(2025, 3, 1))
        einkauf(urlaub, anna, 'Hotel', 300.5d, of(2025, 8, 1))
        einkauf(urlaub, anna, 'Taxi', 12.345d, of(2025, 8, 2))
        flushAndClear()
        entityManager.createQuery('update Group g set g.currencyCode = :c where g.id = :id')
                .setParameter('c', SupportedCurrency.USD).setParameter('id', urlaub.group.id).executeUpdate()
        loginAs(anna)
        def (haushaltId, urlaubId) = [haushalt.group.id, urlaub.group.id]
        LOG.info('Szenario: Anna {}; Haushalt {} (EUR, Pizza 30), Urlaub {} (USD, Hotel 300.5, Taxi 12.345)', anna.id, haushaltId, urlaubId)

        when:
        def result = exportService.loadExportData(null)
        def zeilen = result.collectEntries { [(it.groupId()): it.carts().collect { [it.title(), it.amount(), it.currencyCode()] }] }
        LOG.info('exportService.loadExportData(null) -> {}', zeilen)

        then:
        result*.groupId() == [haushaltId, urlaubId]
        zeilen[haushaltId] == [['Pizza', 30d, 'EUR']]
        zeilen[urlaubId] == [['Taxi', 12.345d, 'USD'], ['Hotel', 300.5d, 'USD']]
    }

    def "Betrag mit mehr als zwei Nachkommastellen wird als gespeicherter Rohwert übernommen"() {
        given:
        def anna = fixtures.user(name: 'Anna')
        def wg = fixtures.group(owner: anna, memberSince: SEIT)
        einkauf(wg, anna, 'Krumm', 12.345d, of(2025, 3, 1))
        flushAndClear()
        loginAs(anna)
        def gid = wg.group.id
        LOG.info('Szenario: Gruppe {}, Anna {} kauft für 12.345', gid, anna.id)

        when:
        def amount = exportService.loadExportData(gid)[0].carts()[0].amount()
        LOG.info('exportService.loadExportData({}) -> Betrag {}', gid, amount)

        then:
        amount == 12.345d
    }

    def "DIV-124: Gleichnamige Mitglieder einer Gruppe erhalten in Carts und Mitgliedschaften den Zusatz (#id)"() {
        given:
        def anna = fixtures.user(name: 'Anna')
        def ben1 = fixtures.user(name: 'Ben')
        def ben2 = fixtures.user(name: 'Ben')
        def wg = fixtures.group(owner: anna, members: [ben1, ben2], memberSince: SEIT)
        einkauf(wg, ben1, 'Pizza', 30d, of(2025, 3, 1))
        einkauf(wg, ben2, 'Kino', 12d, of(2025, 3, 2))
        einkauf(wg, anna, 'Brot', 3d, of(2025, 3, 3))
        flushAndClear()
        loginAs(anna)
        def (gid, annaId, ben1Id, ben2Id) = [wg.group.id, anna.id, ben1.id, ben2.id]
        LOG.info('Szenario: Gruppe {}, Owner Anna {}, Mitglieder Ben {} und Ben {}; je ein Cart', gid, annaId, ben1Id, ben2Id)

        when:
        def export = exportService.loadExportData(gid)[0]
        def cartNamen = export.carts().collectEntries { [it.title(), it.userName()] }
        def mitgliedschaften = export.memberships()*.userName() as Set
        LOG.info('exportService.loadExportData({}) -> Carts {}, Mitgliedschaften {}', gid, cartNamen, mitgliedschaften)

        then:
        cartNamen == [Brot: 'Anna', Kino: "Ben (#${ben2Id})".toString(), Pizza: "Ben (#${ben1Id})".toString()]
        mitgliedschaften == ['Anna', "Ben (#${ben1Id})".toString(), "Ben (#${ben2Id})".toString()] as Set
    }

    def "DIV-124: Gleicher Name in zwei Gruppen ohne Kollision innerhalb der Gruppe bleibt im Alle-Gruppen-Export ohne Zusatz"() {
        given:
        def anna = fixtures.user(name: 'Anna')
        def benA = fixtures.user(name: 'Ben')
        def benB = fixtures.user(name: 'Ben')
        def haushalt = fixtures.group(owner: anna, members: [benA], memberSince: SEIT)
        def urlaub = fixtures.group(owner: anna, members: [benB], memberSince: SEIT)
        einkauf(haushalt, benA, 'Pizza', 30d, of(2025, 3, 1))
        einkauf(urlaub, benB, 'Hotel', 300d, of(2025, 8, 1))
        flushAndClear()
        loginAs(anna)
        def (haushaltId, urlaubId) = [haushalt.group.id, urlaub.group.id]
        LOG.info('Szenario: Anna {}; Haushalt {} mit Ben {}, Urlaub {} mit Ben {}', anna.id, haushaltId, benA.id, urlaubId, benB.id)

        when:
        def result = exportService.loadExportData(null)
        def namen = result.collectEntries { [it.groupId(), (it.carts()*.userName() + it.memberships()*.userName()) as Set] }
        LOG.info('exportService.loadExportData(null) -> Namen je Gruppe {}', namen)

        then:
        namen == [(haushaltId): ['Ben', 'Anna'] as Set, (urlaubId): ['Ben', 'Anna'] as Set]
    }

    private void einkauf(GroupScenario scenario, user, String title, double amount, LocalDate date) {
        fixtures.cart(scenario, user: user, title: title, amount: amount,
                datePurchased: DateUtils.toDate(date))
    }
}
