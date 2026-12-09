package com.github.svenfran.budgetapp.budgetappbackend.controller

import com.fasterxml.jackson.databind.ObjectMapper
import com.github.svenfran.budgetapp.budgetappbackend.entity.User
import com.github.svenfran.budgetapp.budgetappbackend.helper.DateUtils
import com.github.svenfran.budgetapp.budgetappbackend.repository.UserRepository
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.ApiRequests
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.IntegrationSpec
import org.slf4j.Logger
import org.slf4j.LoggerFactory
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.mock.web.MockHttpServletResponse

import java.time.LocalDate

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put

/**
 * Gruppenbeginn als Untergrenze für Ausgaben (DIV-132), szenarioübergreifend über die API.
 *
 * - T30/T31 (AK5): Pflichtszenario – der Owner legt eine Gruppe mit vergangenem Beginn S an und erfasst Ausgaben ab
 *   S; der Vortag wird beim Anlegen und Verschieben abgelehnt. Übersicht, Jahres- und Monatsansicht enthalten die
 *   Ausgaben, alle Anteile liegen beim Owner. Parametrisiert für S im laufenden Monat und mehrere Jahre zurück.
 * - T33 (AK6): Untergrenze je Schreibpfad (Einkauf anlegen/ändern, Ausgleichszahlung anlegen/ändern) für Zahler und
 *   Empfänger, aktuelle und ehemalige Parteien. Ein Beitritt per Code beginnt immer „jetzt“, deshalb kommen historische
 *   Zeiträume aus Fixtures. Der Fehler nennt den Zahler vor dem Empfänger (details.userId); die Empfängerfälle haben
 *   deshalb eine am Testdatum gültige Zahlerin.
 * - Die Untergrenze selbst ist kein eigener Check: Mitgliedschaften beginnen nie vor dem Gruppenbeginn (Invariante),
 *   die bestehende Mitgliedschaftsprüfung greift damit auch für S.
 */
class GroupStartDateScenarioApiSpec extends IntegrationSpec implements ApiRequests {

    private static final Logger LOG = LoggerFactory.getLogger(GroupStartDateScenarioApiSpec)

    private static final LocalDate HEUTE = LocalDate.of(2026, 12, 20)
    private static final LocalDate S = LocalDate.of(2026, 12, 1)

    @Autowired ObjectMapper objectMapper
    @Autowired UserRepository userRepository

    def "Pflichtszenario (#fall): Gruppe mit Beginn #start, Ausgaben ab Beginn, Vortag abgelehnt, nur der Owner trägt alles (T30/T31)"() {
        given:
        def anna = fixtures.user(name: 'Anna')
        def annaId = anna.id
        testClock.today = HEUTE
        LOG.info('Szenario: Anna {} (angemeldet) legt eine Gruppe mit startDate {} an; heute {}; Ausgaben {} und {}, Vortag {}',
                annaId, start, HEUTE, tag1, tag2, vortag)

        when: 'Gruppe über den Produktivpfad anlegen, Standardkategorie lesen'
        def gruppe = send(post('/api/groups/add'), user: anna, body: [name: 'WG', startDate: start.toString()])
        def groupId = json(gruppe).id as Long
        def kategorieId = json(send(get('/api/groups/categories/{id}', groupId), user: anna)).find { !it.settlement }.id

        and: 'zwei Ausgaben ab dem Beginn'
        def erste = send(post('/api/carts/add'), user: anna, body: einkauf(groupId, kategorieId, 30, tag1))
        def zweite = send(post('/api/carts/add'), user: anna, body: einkauf(groupId, kategorieId, 20, tag2))
        def zweiteAntwort = json(zweite)
        LOG.info('Antwort: Gruppe {} ({}), Kategorie {}; Ausgaben {} / {} am {}', groupId, gruppe.status, kategorieId,
                erste.status, zweite.status, [json(erste).datePurchased, zweiteAntwort.datePurchased])

        and: 'Vortag beim Anlegen und beim Verschieben der zweiten Ausgabe'
        def anlegen = send(post('/api/carts/add').header('X-Error-Format', 'json'), user: anna,
                body: einkauf(groupId, kategorieId, 10, vortag))
        def anlegenAntwort = json(anlegen)
        def verschieben = send(put('/api/carts/update').header('X-Error-Format', 'json'), user: anna,
                body: zweiteAntwort + [datePurchased: vortag.toString()])
        def verschiebenAntwort = json(verschieben)
        flushAndClear()
        def zweiteGelesen = json(send(get('/api/carts/{id}', zweiteAntwort.id as Long), user: anna)).datePurchased
        LOG.info('Antwort: Vortag anlegen {} {}, verschieben {} {}; zweite Ausgabe danach am {}', anlegen.status,
                anlegenAntwort, verschieben.status, verschiebenAntwort, zweiteGelesen)

        and: 'Übersicht sowie Jahres- und Monatsansicht'
        def gesamt = json(send(get('/api/spendings/{groupId}', groupId), user: anna))
        def jahr = json(send(get('/api/spendings/{groupId}/{year}', groupId, start.year), user: anna))
        def monat = jahr.spendingsPerMonth.find { it.month == start.monthValue }
        LOG.info('Antwort: gesamt {} [userId, sum, diff] {}; Jahr {} Summe {} Monate {}; Monat {} Summe {} Nutzer {}',
                gesamt.spendingsTotalYear.sumTotalYear, werte(gesamt.spendingsTotalYear.spendingsTotalUser), start.year,
                jahr.spendingsTotalYear.sumTotalYear, jahr.spendingsPerMonth*.month, start.monthValue,
                monat?.sumTotalMonth, werte(monat?.spendingsMonthlyUser))

        then: 'Gruppe und beide Ausgaben angelegt'
        gruppe.status == 201
        json(gruppe).startDate == start.toString()
        [erste.status, zweite.status] == [201, 201]

        and: 'der Vortag wird beim Anlegen und Verschieben abgelehnt, details.userId nennt den Owner'
        anlegen.status == 400
        anlegenAntwort.code == 'DATE_NOT_WITHIN_MEMBERSHIP'
        anlegenAntwort.details == [userId: annaId]
        verschieben.status == 400
        verschiebenAntwort.code == 'DATE_NOT_WITHIN_MEMBERSHIP'
        verschiebenAntwort.details == [userId: annaId]
        zweiteGelesen == tag2.toString()

        and: 'Übersicht: nur der Owner, alle Anteile bei ihm, Saldo 0'
        gesamt.spendingsTotalYear.sumTotalYear == 50
        werte(gesamt.spendingsTotalYear.spendingsTotalUser) == [[annaId, 50, 0]]

        and: 'Jahres- und Monatsansicht enthalten beide Ausgaben'
        jahr.spendingsTotalYear.sumTotalYear == 50
        werte(jahr.spendingsTotalYear.spendingsTotalUser) == [[annaId, 50, 0]]
        jahr.spendingsPerMonth*.month == [start.monthValue]
        monat.sumTotalMonth == 50
        werte(monat.spendingsMonthlyUser) == [[annaId, 50, 0]]

        where:
        fall                   | start                    | tag1                     | tag2                      | vortag
        'Pflichtszenario'      | S                        | S                        | LocalDate.of(2026, 12, 10) | LocalDate.of(2026, 11, 30)
        'mehrere Jahre zurück' | LocalDate.of(2019, 1, 1) | LocalDate.of(2019, 1, 1) | LocalDate.of(2019, 1, 10)  | LocalDate.of(2018, 12, 31)
    }

    def "Untergrenze Gruppenbeginn: #pfad #zahler -> #empfaenger am Beginn ok, am Vortag 400 mit userId #betroffen (T33)"() {
        given: 'Anna (Owner) und Ben offen ab S = Gruppenbeginn; Cleo war Mitglied von S bis 10.12.'
        testClock.today = HEUTE
        def anna = fixtures.user(name: 'Anna')
        def ben = fixtures.user(name: 'Ben')
        def cleo = fixtures.user(name: 'Cleo')
        def wg = fixtures.group(owner: anna, members: [ben], memberSince: S, startDate: S)
        fixtures.membership(wg, cleo, membershipStart: DateUtils.toDate(S),
                membershipEnd: DateUtils.toDate(LocalDate.of(2026, 12, 10)))
        def (groupId, kategorieId) = [wg.group.id, wg.category.id]
        def ids = [Anna: anna.id, Ben: ben.id, Cleo: cleo.id, '–': null]
        // Für Cleo (ehemalig) handelt Anna als Empfängerin; sonst handelt der Zahler
        def akteur = zahler == 'Ben' ? ben : anna

        and: 'für die Änderungspfade: bestehender Eintrag am #ausgangstag'
        def bestehend = ausgangstag == null ? null
                : anlegen(pfad, akteur, groupId, kategorieId, ids[zahler], ids[empfaenger], ausgangstag)
        LOG.info('Szenario: Gruppe {} (startDate {}), Anna {} (Owner), Ben {}, Cleo {} (ehemalig bis 2026-12-10); ' +
                '{} als {}, {} -> {}; bestehend {} am {}; heute {}', groupId, S, ids.Anna, ids.Ben, ids.Cleo, pfad,
                akteur.id, zahler, empfaenger, bestehend?.id, ausgangstag, HEUTE)

        when:
        def amBeginn = schreiben(pfad, akteur, groupId, kategorieId, ids[zahler], ids[empfaenger], S, bestehend)
        def amBeginnTag = tage(json(amBeginn))
        def amVortag = schreiben(pfad, akteur, groupId, kategorieId, ids[zahler], ids[empfaenger], S.minusDays(1),
                bestehend == null ? null : json(amBeginn))
        def fehler = json(amVortag)
        flushAndClear()
        def danach = bestehend == null ? null : json(send(get('/api/carts/{id}', bestehend.id as Long), user: akteur)).datePurchased
        LOG.info('Antwort: am Beginn {} {}; am Vortag {} {}; bestehender Eintrag danach am {}', amBeginn.status,
                amBeginnTag, amVortag.status, fehler, danach)

        then:
        amBeginn.status == (pfad.contains('settlement') ? 200 : 201)
        amBeginnTag.every { it == S.toString() }
        amVortag.status == 400
        fehler.code == 'DATE_NOT_WITHIN_MEMBERSHIP'
        fehler.details == [userId: ids[betroffen]]
        bestehend == null || danach == S.toString()

        where:
        pfad                                       | zahler | empfaenger | ausgangstag                || betroffen
        'POST /api/carts/add'                      | 'Ben'  | '–'        | null                       || 'Ben'
        'PUT /api/carts/update'                    | 'Ben'  | '–'        | LocalDate.of(2026, 12, 10) || 'Ben'
        'POST /api/carts/settlement-payment/add'   | 'Anna' | 'Ben'      | null                       || 'Anna'
        'PUT /api/carts/settlement-payment/update' | 'Anna' | 'Ben'      | LocalDate.of(2026, 12, 10) || 'Anna'
        'POST /api/carts/settlement-payment/add'   | 'Cleo' | 'Anna'     | null                       || 'Cleo'
        'PUT /api/carts/settlement-payment/update' | 'Cleo' | 'Anna'     | LocalDate.of(2026, 12, 5)  || 'Cleo'
    }

    def "Empfängerprüfung: #pfad Anna -> #empfaenger (#art) am Beginn E ok, am Vortag 400 mit userId #empfaenger (T33)"() {
        given: 'Anna (Owner) offen ab S; Dora aktuell ab E = S + 5; Erik ehemalig von E bis 15.12.'
        testClock.today = HEUTE
        def e = S.plusDays(5)
        def anna = fixtures.user(name: 'Anna')
        def dora = fixtures.user(name: 'Dora')
        def erik = fixtures.user(name: 'Erik')
        def wg = fixtures.group(owner: anna, memberSince: S, startDate: S)
        // Dora muss in members stehen (aktuelles Mitglied); erst verknüpfen, dann die Historie (siehe Fixtures.group)
        wg.group.addMember(dora)
        userRepository.save(dora)
        fixtures.membership(wg, dora, membershipStart: DateUtils.toDate(e))
        fixtures.membership(wg, erik, membershipStart: DateUtils.toDate(e),
                membershipEnd: DateUtils.toDate(LocalDate.of(2026, 12, 15)))
        def groupId = wg.group.id
        def ids = [Anna: anna.id, Dora: dora.id, Erik: erik.id]

        when: 'Anlegen am Beginn E (beim Änderungspfad: anlegen und dann auf den Vortag verschieben)'
        def amBeginn = addSettlement(anna, [amount: 30, groupId: groupId, member: [id: ids[empfaenger]],
                                            datePurchased: e.toString()])
        def amBeginnAntwort = json(amBeginn)
        def amVortag = pfad.startsWith('POST')
                ? addSettlement(anna, [amount: 30, groupId: groupId, member: [id: ids[empfaenger]],
                                       datePurchased: e.minusDays(1).toString()])
                : updateSettlement(anna, [id: amBeginnAntwort[0].settlementId, amount: 30, member: [id: ids[empfaenger]],
                                          datePurchased: e.minusDays(1).toString()])
        def fehler = json(amVortag)
        flushAndClear()
        def danach = json(send(get('/api/carts/{id}', amBeginnAntwort[0].id as Long), user: anna)).datePurchased
        LOG.info('Szenario/Antwort: Gruppe {}, Anna {} (Owner), Dora {} (aktuell ab {}), Erik {} (ehemalig {} bis ' +
                '2026-12-15); {} an {}: am Beginn {} {}, am Vortag {} {}; Zahlung vom Beginn danach am {}', groupId,
                ids.Anna, ids.Dora, e, ids.Erik, e, pfad, empfaenger, amBeginn.status, tage(amBeginnAntwort),
                amVortag.status, fehler, danach)

        then:
        amBeginn.status == 200
        tage(amBeginnAntwort).every { it == e.toString() }
        amVortag.status == 400
        fehler.code == 'DATE_NOT_WITHIN_MEMBERSHIP'
        fehler.details == [userId: ids[empfaenger]]
        danach == e.toString()

        where:
        pfad                                       | empfaenger | art
        'POST /api/carts/settlement-payment/add'   | 'Dora'     | 'aktuell'
        'PUT /api/carts/settlement-payment/update' | 'Dora'     | 'aktuell'
        'POST /api/carts/settlement-payment/add'   | 'Erik'     | 'ehemalig'
        'PUT /api/carts/settlement-payment/update' | 'Erik'     | 'ehemalig'
    }

    /** Legt den Ausgangseintrag für einen Änderungspfad an (Einkauf bzw. Ausgleichszahlung) und gibt die Antwort zurück. */
    private Map anlegen(String pfad, User akteur, Long groupId, Long kategorieId, Long zahlerId, Long empfaengerId, LocalDate tag) {
        def antwort = pfad.contains('settlement')
                ? json(addSettlement(akteur, zahlung(groupId, zahlerId, empfaengerId, tag)))[0]
                : json(send(post('/api/carts/add'), user: akteur, body: einkauf(groupId, kategorieId, 20, tag)))
        LOG.info('Ausgangseintrag: {} {} am {} (Settlement {})', pfad.contains('settlement') ? 'Zahlung' : 'Einkauf',
                antwort.id, antwort.datePurchased, antwort.settlementId)
        antwort as Map
    }

    /** Schreibt über den Pfad am Tag: Anlegen neu, Ändern verschiebt den bestehenden Eintrag (Antwort des Ausgangs). */
    private MockHttpServletResponse schreiben(String pfad, User akteur, Long groupId, Long kategorieId, Long zahlerId,
                                              Long empfaengerId, LocalDate tag, bestehend) {
        def eintrag = bestehend instanceof List ? bestehend[0] : bestehend
        switch (pfad) {
            case 'POST /api/carts/add':
                return send(post('/api/carts/add').header('X-Error-Format', 'json'), user: akteur,
                        body: einkauf(groupId, kategorieId, 20, tag))
            case 'PUT /api/carts/update':
                return send(put('/api/carts/update').header('X-Error-Format', 'json'), user: akteur,
                        body: eintrag + [datePurchased: tag.toString()])
            case 'POST /api/carts/settlement-payment/add':
                return addSettlement(akteur, zahlung(groupId, zahlerId, empfaengerId, tag))
            default:
                return updateSettlement(akteur, [id: eintrag.settlementId, amount: 30, member: [id: empfaengerId],
                                                 datePurchased: tag.toString()])
        }
    }

    private static Map einkauf(Long groupId, kategorieId, Number betrag, LocalDate tag) {
        [title: 'Einkauf', amount: betrag, datePurchased: tag.toString(), groupId: groupId, categoryDto: [id: kategorieId]]
    }

    /** Ausgleichszahlung; payer nur, wenn der Zahler nicht der Handelnde ist (dann Empfänger = Handelnder). */
    private static Map zahlung(Long groupId, Long zahlerId, Long empfaengerId, LocalDate tag) {
        [amount: 30, groupId: groupId, payer: [id: zahlerId], member: [id: empfaengerId], datePurchased: tag.toString()]
    }

    /** Kaufdatum(e) einer Antwort: Einkauf als Objekt, Ausgleichszahlung als Liste von zwei Carts. */
    private static List tage(antwort) {
        antwort instanceof List ? antwort*.datePurchased : [antwort.datePurchased]
    }

    /** [userId, sum, diff] je Nutzer einer Übersichtsliste. */
    private static List werte(List nutzer) {
        nutzer?.collect { [it.userId, it.sum, it.diff] }
    }

    private MockHttpServletResponse addSettlement(User user, Map body) {
        send(post('/api/carts/settlement-payment/add').header('X-Error-Format', 'json'), user: user, body: body)
    }

    private MockHttpServletResponse updateSettlement(User user, Map body) {
        send(put('/api/carts/settlement-payment/update').header('X-Error-Format', 'json'), user: user, body: body)
    }
}
