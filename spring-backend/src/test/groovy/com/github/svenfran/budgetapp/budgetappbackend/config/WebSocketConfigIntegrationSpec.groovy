package com.github.svenfran.budgetapp.budgetappbackend.config

import com.fasterxml.jackson.databind.ObjectMapper
import com.github.svenfran.budgetapp.budgetappbackend.dto.AddEditShoppingItemDto
import com.github.svenfran.budgetapp.budgetappbackend.dto.GroupDto
import com.github.svenfran.budgetapp.budgetappbackend.dto.GroupMembersDto
import com.github.svenfran.budgetapp.budgetappbackend.dto.UserDto
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.IntegrationSpec
import org.slf4j.Logger
import org.slf4j.LoggerFactory
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.beans.factory.annotation.Qualifier
import org.springframework.messaging.MessageHeaders
import org.springframework.messaging.converter.CompositeMessageConverter

import java.nio.charset.StandardCharsets
import java.time.LocalDate

/**
 * Serialisierung der WebSocket-Payloads (DIV-135, Zusatzphase 6W): Der Broker-Konverter aus {@link WebSocketConfig}
 * muss dieselben DTOs schreiben können wie REST – seit DIV-132 tragen die Gruppen-Payloads {@code LocalDate}-Felder
 * ({@code startDate}, seit DIV-134 auch die Mitgliedschaftsbeginne). Mit einem eigenen {@code new ObjectMapper()} ohne
 * JSR-310-Modul scheiterte jede Gruppen-Benachrichtigung ({@code update-group}, {@code delete-group},
 * {@code add-group-member}, {@code remove-group-member}) mit einer {@code MessageConversionException}; der
 * NotificationService loggte sie nur. Der NotificationService ist in den Integration-Specs gemockt, daher prüft diese Spec
 * den echten Konverter des Kontexts direkt. Der Konverter gilt für alle Broker-Payloads: {@code Date} (z. B.
 * {@code dateCreated}) kommt jetzt wie bei REST als ISO-String statt Millisekunden, und die Shopping-Payloads müssen ihre
 * bisherigen Feldnamen behalten (Codex-Implementierungsreview F-003).
 */
class WebSocketConfigIntegrationSpec extends IntegrationSpec {

    private static final Logger LOG = LoggerFactory.getLogger(WebSocketConfigIntegrationSpec)

    @Autowired @Qualifier('brokerMessageConverter') CompositeMessageConverter brokerMessageConverter
    @Autowired ObjectMapper objectMapper

    private String payloadJson(Object dto) {
        def message = brokerMessageConverter.toMessage(dto, new MessageHeaders([:]))
        new String(message.payload as byte[], StandardCharsets.UTF_8)
    }

    def "add-group-member: Payload mit Gruppenbeginn und Mitgliedschaftsbeginnen als ISO-Tage, gleich wie REST"() {
        given:
        def ben = fixtures.user(name: 'ben')
        def wg = fixtures.group(startDate: LocalDate.of(2025, 3, 1), memberSince: LocalDate.of(2025, 3, 1), members: [ben])
        def ownerId = wg.owner.id
        def benId = ben.id
        def dto = new GroupMembersDto(wg.group, new UserDto(ben),
                [(ownerId): LocalDate.of(2025, 3, 1), (benId): LocalDate.of(2025, 4, 20)])
        LOG.info('Szenario: Gruppe {}, Owner {}, Mitglied {} (Beginn 2025-04-20), Gruppenbeginn 2025-03-01', wg.group.id, ownerId, benId)

        when:
        def json = payloadJson(dto)
        def body = objectMapper.readValue(json, Map)
        LOG.info('Broker-Payload: startDate {}, ownerMembershipStart {}, members {}', body.startDate,
                body.ownerMembershipStart, body.members*.membershipStart)

        then:
        body.startDate == '2025-03-01'
        body.ownerMembershipStart == '2025-03-01'
        body.members*.id == [benId]
        body.members*.membershipStart == ['2025-04-20']
        body.updatedMember.id == benId
        json == objectMapper.writeValueAsString(dto)
    }

    def "update-group: Payload mit Gruppenbeginn, gleich wie REST"() {
        given:
        def wg = fixtures.group(startDate: LocalDate.of(2025, 3, 1), memberSince: LocalDate.of(2025, 3, 1))
        def dto = new GroupDto(wg.group)
        LOG.info('Szenario: Gruppe {}, Gruppenbeginn 2025-03-01', wg.group.id)

        when:
        def json = payloadJson(dto)
        def body = objectMapper.readValue(json, Map)
        LOG.info('Broker-Payload: id {}, startDate {}', body.id, body.startDate)

        then:
        body.startDate == '2025-03-01'
        body.dateCreated instanceof String
        (body.dateCreated as String) ==~ /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}.*/
        json == objectMapper.writeValueAsString(dto)
    }

    def "update-item: Shopping-Payload mit unveränderten Feldnamen, gleich wie REST"() {
        given:
        def dto = new AddEditShoppingItemDto(id: 11L, name: 'Milch', completed: true, shoppingListId: 5L, groupId: 3L)
        LOG.info('Szenario: Eintrag {} der Liste {} in Gruppe {}, erledigt', dto.id, dto.shoppingListId, dto.groupId)

        when:
        def json = payloadJson(dto)
        def body = objectMapper.readValue(json, Map)
        LOG.info('Broker-Payload: {}', body)

        then: 'die Felder, die die App liest (completed, nicht isCompleted)'
        body == [id: 11, name: 'Milch', completed: true, shoppingListId: 5, groupId: 3]
        json == objectMapper.writeValueAsString(dto)
    }
}
