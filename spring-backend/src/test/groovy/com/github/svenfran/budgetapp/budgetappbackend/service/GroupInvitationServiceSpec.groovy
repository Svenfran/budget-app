package com.github.svenfran.budgetapp.budgetappbackend.service

import com.github.svenfran.budgetapp.budgetappbackend.entity.GroupInvitation
import com.github.svenfran.budgetapp.budgetappbackend.helper.GroupInvitationCodes
import com.github.svenfran.budgetapp.budgetappbackend.repository.GroupInvitationRepository
import com.github.svenfran.budgetapp.budgetappbackend.repository.GroupMembershipHistoryRepository
import com.github.svenfran.budgetapp.budgetappbackend.repository.UserRepository
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.TestData
import org.springframework.security.crypto.password.PasswordEncoder
import spock.lang.Specification

import java.time.Clock
import java.time.ZoneOffset

/** Erstellen einer Einladung (DIV-125): Kollision eines neuen Codes mit einer vorhandenen Einladung, Konfiguration. */
class GroupInvitationServiceSpec extends Specification {

    def repository = Mock(GroupInvitationRepository)
    def codes = Stub(GroupInvitationCodes)
    def dataLoader = Stub(DataLoaderService)
    def clock = Clock.fixed(TestData.REFERENCE_DATE.atStartOfDay().toInstant(ZoneOffset.UTC), ZoneOffset.UTC)
    def service = new GroupInvitationService(repository, codes, dataLoader,
            new VerificationService(Mock(PasswordEncoder), Mock(UserRepository)), Mock(GroupService),
            Mock(NotificationService), Mock(GroupMembershipHistoryRepository), clock, '7d')

    def setup() {
        def anna = TestData.user(id: 1L)
        dataLoader.getAuthenticatedUser() >> anna
        dataLoader.loadGroupForUpdate(13L) >> TestData.group(id: 13L, owner: anna)
        repository.findFirstByGroupIdAndRevokedAtIsNull(13L) >> Optional.empty()
        codes.hash(_ as String) >> { String code -> "hash-$code".toString() }
        codes.encrypt(13L, _ as String) >> 'verschluesselt'
    }

    def "Kollidiert der erste Code mit einer vorhandenen Einladung, wird neu gezogen und der zweite gespeichert"() {
        given:
        codes.newCode() >>> ['AAAA2222', 'BBBB3333']

        when:
        def result = service.createInvitation(13L)

        then:
        1 * repository.existsByCodeHash('hash-AAAA2222') >> true
        1 * repository.existsByCodeHash('hash-BBBB3333') >> false
        1 * repository.save({ GroupInvitation it -> it.codeHash == 'hash-BBBB3333' && it.groupId == 13L })
        result.created()
        result.invitation().code == 'BBBB-3333'
    }

    def "Nach 5 kollidierenden Codes wird abgebrochen, ohne etwas zu speichern"() {
        given:
        codes.newCode() >>> ['AAAA2222', 'BBBB3333', 'CCCC4444', 'DDDD5555', 'EEEE6666', 'FFFF7777']

        when:
        service.createInvitation(13L)

        then:
        5 * repository.existsByCodeHash(_) >> true
        0 * repository.save(_)
        thrown(IllegalStateException)
    }

    def "Ungültige Gültigkeitsdauer '#wert' wird beim Start abgelehnt"() {
        when:
        new GroupInvitationService(repository, codes, dataLoader,
                new VerificationService(Mock(PasswordEncoder), Mock(UserRepository)), Mock(GroupService),
                Mock(NotificationService), Mock(GroupMembershipHistoryRepository), clock, wert)

        then:
        thrown(IllegalStateException)

        where:
        wert << ['', 'sieben Tage', '0d', '-1d']
    }
}
