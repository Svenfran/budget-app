package com.github.svenfran.budgetapp.budgetappbackend.entity

import com.github.svenfran.budgetapp.budgetappbackend.constants.InvitationRevokeReason
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.TestData
import spock.lang.Specification

/** Zustand einer Gruppeneinladung (DIV-125): aktiv, abgelaufen, beendet. */
class GroupInvitationSpec extends Specification {

    private static final def ERSTELLT = TestData.REFERENCE_DATE.atStartOfDay()

    def "Einladung ist #minuten Minuten nach Ablaufzeit aktiv: #aktiv"() {
        given:
        def einladung = TestData.groupInvitation(createdAt: ERSTELLT, expiresAt: ERSTELLT.plusDays(7))
        def jetzt = ERSTELLT.plusDays(7).plusMinutes(minuten)

        expect:
        einladung.isActiveAt(jetzt) == aktiv
        einladung.isExpiredAt(jetzt) == !aktiv

        where:
        minuten || aktiv
        -1      || true
        0       || false
        1       || false
    }

    def "Beendete Einladung ist auch vor Ablauf nicht aktiv"() {
        given:
        def einladung = TestData.groupInvitation(createdAt: ERSTELLT, expiresAt: ERSTELLT.plusDays(7))

        when:
        einladung.end(ERSTELLT.plusDays(1), InvitationRevokeReason.REVOKED)

        then:
        einladung.isEnded()
        !einladung.isActiveAt(ERSTELLT.plusDays(2))
        einladung.revokedAt == ERSTELLT.plusDays(1)
        einladung.revokeReason == InvitationRevokeReason.REVOKED
    }

    def "Erneutes Beenden ändert Zeitpunkt und Grund nicht"() {
        given:
        def einladung = TestData.groupInvitation()
        einladung.end(ERSTELLT.plusDays(1), InvitationRevokeReason.REVOKED)

        when:
        einladung.end(ERSTELLT.plusDays(2), InvitationRevokeReason.OWNER_CHANGED)

        then:
        einladung.revokedAt == ERSTELLT.plusDays(1)
        einladung.revokeReason == InvitationRevokeReason.REVOKED
    }
}
