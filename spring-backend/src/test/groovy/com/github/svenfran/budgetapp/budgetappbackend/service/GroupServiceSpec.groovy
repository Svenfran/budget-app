package com.github.svenfran.budgetapp.budgetappbackend.service

import com.github.svenfran.budgetapp.budgetappbackend.dto.GroupDto
import com.github.svenfran.budgetapp.budgetappbackend.entity.Group
import com.github.svenfran.budgetapp.budgetappbackend.helper.DateUtils
import com.github.svenfran.budgetapp.budgetappbackend.helper.Translator
import com.github.svenfran.budgetapp.budgetappbackend.repository.CartRepository
import com.github.svenfran.budgetapp.budgetappbackend.repository.CartTemplateRepository
import com.github.svenfran.budgetapp.budgetappbackend.repository.CategoryRepository
import com.github.svenfran.budgetapp.budgetappbackend.repository.GroupCurrencyChangeRepository
import com.github.svenfran.budgetapp.budgetappbackend.repository.GroupInvitationRepository
import com.github.svenfran.budgetapp.budgetappbackend.repository.GroupMembershipHistoryRepository
import com.github.svenfran.budgetapp.budgetappbackend.repository.GroupRepository
import com.github.svenfran.budgetapp.budgetappbackend.repository.SettlementRepository
import com.github.svenfran.budgetapp.budgetappbackend.repository.ShoppingItemRepository
import com.github.svenfran.budgetapp.budgetappbackend.repository.ShoppingListRepository
import com.github.svenfran.budgetapp.budgetappbackend.repository.ShoppingPurchaseRepository
import com.github.svenfran.budgetapp.budgetappbackend.repository.UserRepository
import com.github.svenfran.budgetapp.budgetappbackend.service.mapper.GroupDtoMapper
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.TestData
import org.springframework.security.crypto.password.PasswordEncoder
import spock.lang.Specification

import java.time.Clock
import java.time.Instant
import java.time.LocalDate

/**
 * Gruppe anlegen (DIV-132): Gruppenbeginn und Beginn der Owner-Mitgliedschaft kommen aus einem einzigen Uhr-Zugriff,
 * damit ein Tageswechsel während des Requests sie nicht auf verschiedene UTC-Tage verteilt.
 */
class GroupServiceSpec extends Specification {

    def groupRepository = Mock(GroupRepository)
    def historyService = Mock(GroupMembershipHistoryService)
    def dataLoader = Stub(DataLoaderService)
    def clock = Stub(Clock)
    def service = new GroupService(groupRepository, new GroupDtoMapper(), Mock(CartRepository), Mock(CategoryRepository),
            Mock(ShoppingListRepository), Mock(ShoppingItemRepository), Mock(ShoppingPurchaseRepository),
            Mock(SettlementRepository), historyService, Mock(GroupMembershipHistoryRepository), dataLoader,
            new VerificationService(Mock(PasswordEncoder), Mock(UserRepository)), Mock(NotificationService),
            Mock(CartTemplateRepository), Mock(GroupCurrencyChangeRepository), Mock(GroupInvitationRepository),
            Stub(Translator), clock)

    def "Gruppe anlegen kurz vor Mitternacht: Gruppenbeginn und Owner-Beginn am selben UTC-Tag"() {
        given: 'die Uhr springt nach dem ersten Zugriff in den nächsten Tag'
        def anna = TestData.user(id: 1L)
        dataLoader.getAuthenticatedUser() >> anna
        clock.instant() >>> [Instant.parse('2026-12-19T23:59:59.999Z'), Instant.parse('2026-12-20T00:00:00Z')]

        when:
        service.addGroup(new GroupDto(name: 'Reise'))

        then:
        1 * groupRepository.save({ Group it -> it.startDate == LocalDate.of(2026, 12, 19) }) >> { Group it -> it.id = 13L; it }
        1 * historyService.startGroupMembershipForOwner(anna, { it.id == 13L },
                { Date it -> DateUtils.toLocalDate(it) == LocalDate.of(2026, 12, 19) })
    }
}
