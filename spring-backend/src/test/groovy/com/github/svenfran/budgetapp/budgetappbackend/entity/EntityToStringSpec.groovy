package com.github.svenfran.budgetapp.budgetappbackend.entity

import com.github.svenfran.budgetapp.budgetappbackend.constants.InvitationRevokeReason
import com.github.svenfran.budgetapp.budgetappbackend.constants.SessionRevokeReason
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.TestData
import spock.lang.Specification

/**
 * toString der Entities: nur eigene Werte und IDs der @ManyToOne-Beziehungen, keine Collections.
 *
 * - Gegenseitige Referenzen (User ↔ Group, Group ↔ Cart) dürfen keinen StackOverflowError auslösen — sonst
 *   verschluckt der Surefire-/Failsafe-Listener einen scheiternden Spock-Vergleich, der eine Entity rendert.
 * - Ob toString Lazy-Beziehungen nachlädt, prüft EntityToStringIntegrationSpec.
 */
class EntityToStringSpec extends Specification {

    def "toString eines Nutzers mit Gruppe, in der er Owner und Mitglied ist, wirft keinen Fehler"() {
        given:
        def anna = TestData.user(id: 1L, name: 'Anna')
        def group = TestData.group(id: 10L, name: 'WG', owner: anna)
        group.addMember(anna)

        when:
        def text = anna.toString()

        then:
        text == "User{id=1, name='Anna'}"
    }

    def "toString einer Gruppe mit Mitgliedern, Owner und Einkäufen wirft keinen Fehler"() {
        given:
        def anna = TestData.user(id: 1L, name: 'Anna')
        def ben = TestData.user(id: 2L, name: 'Ben')
        def group = TestData.group(id: 10L, name: 'WG', owner: anna)
        group.addMember(anna)
        group.addMember(ben)
        def cart = TestData.cart(id: 100L, group: group, user: ben)
        group.carts.add(cart)
        ben.carts.add(cart)

        when:
        def text = group.toString()

        then:
        text == "Group{id=10, name='WG', dateCreated=null, lastUpdate=null, lastUpdateShoppingList=null, listOrderRevision=0, currencyCode=EUR, startDate=2024-06-15, ownerId=1}"
    }

    def "toString eines Einkaufs, der in den Einkäufen seiner Gruppe steht, wirft keinen Fehler"() {
        given:
        def anna = TestData.user(id: 1L)
        def group = TestData.group(id: 10L, owner: anna)
        group.addMember(anna)
        def category = TestData.category(id: 20L, group: group)
        def template = TestData.cartTemplate(id: 30L)
        def cart = TestData.cart(id: 100L, title: 'Pizza', group: group, user: anna, category: category, template: template)
        group.carts.add(cart)
        anna.carts.add(cart)

        when:
        def text = cart.toString()

        then:
        text.startsWith("Cart{id=100, title='Pizza'")
        text.endsWith(", groupId=10, userId=1, categoryId=20, templateId=30, settlementId=null}")
    }

    def "toString einer Ausgleichszahlung und ihres Einkaufs gibt Beziehungen nur als ID aus"() {
        given:
        def anna = TestData.user(id: 1L)
        def ben = TestData.user(id: 2L)
        def group = TestData.group(id: 10L, owner: anna)
        def settlement = TestData.settlement(id: 70L, amount: 12.5d, group: group, payer: anna, receiver: ben, createdBy: ben)
        def cart = TestData.cart(id: 100L, group: group, user: anna, settlement: settlement)

        when:
        def settlementText = settlement.toString()
        def cartText = cart.toString()

        then:
        settlementText.startsWith('Settlement{id=70, amount=12.5, ')
        settlementText.endsWith(', groupId=10, payerId=1, receiverId=2, createdById=2}')
        cartText.endsWith(', templateId=null, settlementId=70}')
    }

    def "toString einer migrierten Ausgleichszahlung ohne Ersteller wirft keinen Fehler"() {
        given:
        def settlement = TestData.settlement(id: 71L)

        when:
        def text = settlement.toString()

        then:
        text.endsWith(', groupId=null, payerId=null, receiverId=null, createdById=null}')
    }

    def "Passwort und E-Mail erscheinen nicht in toString des Nutzers"() {
        given:
        def anna = TestData.user(email: 'anna.geheim@divvy.test', password: 'passwort-hash-4711')

        when:
        def text = anna.toString()

        then:
        !text.contains('anna.geheim')
        !text.contains('passwort-hash-4711')
    }

    def "toString ohne Owner, Template und Kategorie wirft keinen Fehler"() {
        given:
        def group = TestData.group(id: 10L)
        def cart = TestData.cart(id: 100L, group: group, user: TestData.user(id: 1L))

        when:
        def groupText = group.toString()
        def cartText = cart.toString()

        then:
        groupText.endsWith(", ownerId=null}")
        cartText.endsWith(", groupId=10, userId=1, categoryId=null, templateId=null, settlementId=null}")
    }

    def "toString von Kategorie, Einkaufsliste und Eintrag gibt Beziehungen nur als ID aus"() {
        given:
        def group = TestData.group(id: 10L, name: 'WG')
        def category = TestData.category(id: 20L, name: 'Lebensmittel', group: group, carts: [] as Set)
        def list = TestData.shoppingList(id: 40L, name: 'Wocheneinkauf', group: group)
        def item = TestData.shoppingItem(id: 50L, name: 'Milch', completed: true, shoppingList: list)
        group.categories.add(category)
        group.shoppingLists.add(list)
        list.shoppingItems.add(item)

        when:
        def categoryText = category.toString()
        def listText = list.toString()
        def itemText = item.toString()

        then:
        categoryText == "Category{id=20, name='Lebensmittel', settlement=false, groupId=10}"
        listText == "ShoppingList{id=40, name='Wocheneinkauf', dateCreated=null, lastUpdate=null, sortOrder=0, itemOrderRevision=0, groupId=10}"
        itemText == "ShoppingItem{id=50, name='Milch', isCompleted=true, dateCreated=null, lastUpdate=null, sortOrder=0, shoppingListId=40}"
    }

    def "toString einer Gruppeneinladung enthält weder Hash noch verschlüsselten Code"() {
        given: "DIV-125"
        def einladung = TestData.groupInvitation(id: 70L, groupId: 10L, createdByUserId: 1L, codeHash: 'cd' * 32,
                codeEncrypted: 'geheim-verschluesselt', revokeReason: InvitationRevokeReason.REVOKED,
                costShareStart: java.time.LocalDate.of(2025, 3, 10))

        when:
        def text = einladung.toString()

        then:
        text.startsWith('GroupInvitation{id=70, groupId=10, createdByUserId=1, ')
        text.endsWith(', revokeReason=REVOKED, costShareStart=2025-03-10}')
        !text.contains('cdcd')
        !text.contains('geheim-verschluesselt')
    }

    def "toString von Session und Refresh Token enthält weder Hash noch Geräte-ID, Beziehungen nur als ID"() {
        given: "DIV-65"
        def anna = TestData.user(id: 1L)
        def session = TestData.authSession(id: 80L, deviceId: 'geraet-4711', user: anna,
                revokeReason: SessionRevokeReason.LOGOUT)
        def nachfolger = TestData.refreshToken(id: 91L, session: session)
        def token = TestData.refreshToken(id: 90L, tokenHash: 'ab' * 32, session: session, replacedBy: nachfolger)

        when:
        def sessionText = session.toString()
        def tokenText = token.toString()

        then:
        sessionText.startsWith('AuthSession{id=80, ')
        sessionText.endsWith(', revokeReason=LOGOUT, userId=1}')
        !sessionText.contains('geraet-4711')
        tokenText.startsWith('RefreshToken{id=90, ')
        tokenText.endsWith(', sessionId=80, replacedById=91}')
        !tokenText.contains('abab')
    }
}
