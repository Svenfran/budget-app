package com.github.svenfran.budgetapp.budgetappbackend.service;

import com.github.svenfran.budgetapp.budgetappbackend.constants.InvitationRevokeReason;
import com.github.svenfran.budgetapp.budgetappbackend.constants.SupportedCurrency;
import com.github.svenfran.budgetapp.budgetappbackend.dto.*;
import com.github.svenfran.budgetapp.budgetappbackend.entity.*;
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.*;
import com.github.svenfran.budgetapp.budgetappbackend.helper.DateUtils;
import com.github.svenfran.budgetapp.budgetappbackend.helper.Translator;
import com.github.svenfran.budgetapp.budgetappbackend.repository.*;
import com.github.svenfran.budgetapp.budgetappbackend.service.mapper.GroupDtoMapper;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.Date;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.stream.Collectors;
import java.util.stream.Stream;

@Service
public class GroupService {

    private final GroupRepository groupRepository;

    private final GroupDtoMapper groupDtoMapper;

    private final CartRepository cartRepository;

    private final CategoryRepository categoryRepository;

    private final ShoppingListRepository shoppingListRepository;

    private final ShoppingItemRepository shoppingItemRepository;

    private final ShoppingPurchaseRepository shoppingPurchaseRepository;

    private final SettlementRepository settlementRepository;

    private final GroupMembershipHistoryService groupMembershipHistoryService;

    private final GroupMembershipHistoryRepository gmhRepository;

    private final DataLoaderService dataLoaderService;

    private final VerificationService verificationService;

    private final NotificationService notificationService;

    private final CartTemplateRepository cartTemplateRepository;

    private final GroupCurrencyChangeRepository groupCurrencyChangeRepository;

    private final GroupInvitationRepository groupInvitationRepository;

    private final Translator translator;

    private final Clock clock;

    public GroupService(GroupRepository groupRepository, GroupDtoMapper groupDtoMapper, CartRepository cartRepository,
                        CategoryRepository categoryRepository, ShoppingListRepository shoppingListRepository,
                        ShoppingItemRepository shoppingItemRepository,
                        ShoppingPurchaseRepository shoppingPurchaseRepository,
                        SettlementRepository settlementRepository,
                        GroupMembershipHistoryService groupMembershipHistoryService,
                        GroupMembershipHistoryRepository gmhRepository, DataLoaderService dataLoaderService,
                        VerificationService verificationService, NotificationService notificationService,
                        CartTemplateRepository cartTemplateRepository,
                        GroupCurrencyChangeRepository groupCurrencyChangeRepository,
                        GroupInvitationRepository groupInvitationRepository, Translator translator, Clock clock) {
        this.groupRepository = groupRepository;
        this.groupDtoMapper = groupDtoMapper;
        this.cartRepository = cartRepository;
        this.categoryRepository = categoryRepository;
        this.shoppingListRepository = shoppingListRepository;
        this.shoppingItemRepository = shoppingItemRepository;
        this.shoppingPurchaseRepository = shoppingPurchaseRepository;
        this.settlementRepository = settlementRepository;
        this.groupMembershipHistoryService = groupMembershipHistoryService;
        this.gmhRepository = gmhRepository;
        this.dataLoaderService = dataLoaderService;
        this.verificationService = verificationService;
        this.notificationService = notificationService;
        this.cartTemplateRepository = cartTemplateRepository;
        this.groupCurrencyChangeRepository = groupCurrencyChangeRepository;
        this.groupInvitationRepository = groupInvitationRepository;
        this.translator = translator;
        this.clock = clock;
    }


    public Stream<Group> getGroupsByMemberOrOwner() throws UserNotFoundException {
        var user = dataLoaderService.getAuthenticatedUser();
        var member = new HashSet<User>();
        member.add(user);
        var groupsMember = groupRepository.findGroupsByMembersInOrderById(member);
        var groupsOwner = groupRepository.findGroupsByOwnerOrderById(user);
        return Stream.concat(groupsOwner.stream(), groupsMember.stream()).sorted((a,b) -> (int) (a.getId() - b.getId()));
    }

    /** Wie getGroupsByMemberOrOwner, aber jede Gruppe genau einmal (der Owner kann zugleich in members stehen), nach ID sortiert. */
    public List<Group> getDistinctGroupsByMemberOrOwner() throws UserNotFoundException {
        return getGroupsByMemberOrOwner()
                .collect(Collectors.toMap(Group::getId, group -> group, (first, duplicate) -> first, TreeMap::new))
                .values().stream().toList();
    }

    public List<GroupSideNavDto> getGroupsForSideNav() throws UserNotFoundException {
        return getGroupsByMemberOrOwner().map(GroupSideNavDto::new).toList();
    }

    public List<GroupOverviewDto> getGroupsForGroupOverview() throws UserNotFoundException {
        var groups = getGroupsByMemberOrOwner().toList();
        if (groups.isEmpty()) return List.of();
        // eine Abfrage für alle Gruppen statt einer je Gruppe (DIV-77)
        var groupIdsWithBookings = cartRepository.findGroupIdsWithCarts(groups.stream().map(Group::getId).toList());
        return groups.stream()
                .map(group -> new GroupOverviewDto(group, groupIdsWithBookings.contains(group.getId())))
                .toList();
    }

    public GroupMembersDto getGroupMembers(Long groupId) throws UserNotFoundException, GroupNotFoundException, NotOwnerOrMemberOfGroupException {
        var user = dataLoaderService.getAuthenticatedUser();
        var group = dataLoaderService.loadGroup(groupId);
        verificationService.verifyIsPartOfGroup(user, group);
        return new GroupMembersDto(group, membershipStarts(gmhRepository.findByGroupIdAndMembershipEndIsNull(group.getId())));
    }

    /** Beginn (UTC-Tag) der offenen Historienzeilen je User-ID für {@link GroupMembersDto} (DIV-134). */
    private static Map<Long, LocalDate> membershipStarts(List<GroupMembershipHistory> openRows) {
        var starts = new HashMap<Long, LocalDate>();
        openRows.forEach(row -> starts.put(row.getUserId(), DateUtils.toLocalDate(row.getMembershipStart())));
        return starts;
    }

    /**
     * Neue Gruppe mit dem Aufrufer als Owner. Gruppenbeginn (DIV-132): optional {@code startDate} (UTC-Tag, höchstens
     * heute, beliebig weit zurück), sonst heute. Die Owner-Mitgliedschaft beginnt am Gruppenbeginn: bei einem gesendeten
     * Datum um 00:00 UTC dieses Tages, sonst jetzt. Erst prüfen, dann schreiben: ein abgelehnter Request legt nichts an.
     */
    @Transactional(rollbackFor = Exception.class)
    public GroupDto addGroup(GroupDto groupDto) throws UserNotFoundException, UnsupportedCurrencyException,
            InvalidGroupStartDateException {
        var user = dataLoaderService.getAuthenticatedUser();
        var currency = SupportedCurrency.fromCode(groupDto.getCurrencyCode());
        // Ein Uhr-Zugriff für Prüfung, Gruppenbeginn und Owner-Beginn: ein Tageswechsel zwischen zwei Zugriffen ließe
        // sonst z. B. die Owner-Mitgliedschaft erst am Folgetag beginnen.
        Date now = Date.from(clock.instant());
        LocalDate today = DateUtils.toLocalDate(now);
        LocalDate requested = groupDto.getStartDate();
        verificationService.verifyGroupStartDateNotInFuture(requested, today);

        var newGroup = groupDtoMapper.GroupDtoToEntity(groupDto, user, currency);
        // Anlegen legt immer eine neue Gruppe an; eine Client-Id würde per merge eine bestehende, evtl. fremde Gruppe
        // überschreiben (DIV-132, wie DIV-73). Die App sendet hier einen Zeitstempel als Id.
        newGroup.setId(null);
        newGroup.setStartDate(requested != null ? requested : today);
        Date ownerStart = requested != null ? DateUtils.toDate(requested) : now;
        var group = groupRepository.save(newGroup);
        createDefaultCategories(group);
        groupMembershipHistoryService.startGroupMembershipForOwner(user, group, ownerStart);
        return new GroupDto(group);
    }

    /**
     * Name und Währung einer Gruppe ändern (nur Owner). Erst alle Prüfungen, dann die Änderungen: Ein abgelehnter Request
     * ändert nichts, auch nicht den Namen (rollbackFor, weil die fachlichen Exceptions checked sind). {@code startDate}
     * im Request wird ignoriert, der Gruppenbeginn ist nach dem Anlegen unveränderlich (DIV-132, E4).
     * <p>
     * Währungswechsel (DIV-77): keine Umrechnung, alle Beträge gelten danach in der neuen Währung. Hat die Gruppe Buchungen,
     * ist {@code confirmCurrencyChange == true} Pflicht (sonst 409). Fehlt {@code currencyCode}, bleibt die Währung (alte
     * Clients). Die Zeilensperre serialisiert gleichzeitige Änderungen, das Protokoll bleibt eine lückenlose Kette. Eine
     * Buchung, die ein Mitglied währenddessen anlegt, wird bewusst nicht gesperrt: Sie gilt wie alle bestehenden Beträge
     * in der neuen Währung (D3, akzeptiert).
     * <p>
     * Sperrprotokoll (DIV-125): erst den Nutzer ({@code FOR NO KEY UPDATE}), dann die Gruppe. Der Währungswechsel
     * schreibt unter der Gruppensperre eine Zeile mit FK auf den Nutzer; ohne die vorherige Nutzersperre bildete das mit
     * der Kontolöschung (Nutzer → Gruppen) einen Sperrzyklus.
     */
    @Transactional(rollbackFor = Exception.class)
    public GroupDto updateGroup(GroupDto groupDto) throws UserNotFoundException, GroupNotFoundException,
            NotOwnerOfGroupException, UnsupportedCurrencyException, CurrencyChangeConfirmationRequiredException {
        var user = dataLoaderService.getAuthenticatedUser();
        dataLoaderService.lockUserNoKeyUpdate(user.getId());
        var group = dataLoaderService.loadGroupForUpdate(groupDto.getId());
        verificationService.verifyIsGroupOwner(user, group);
        var requestedCurrency = SupportedCurrency.fromCode(groupDto.getCurrencyCode());
        var oldCurrency = group.getCurrencyCode();
        var currencyChanged = requestedCurrency != null && requestedCurrency != oldCurrency;
        if (currencyChanged) {
            verificationService.verifyCurrencyChangeConfirmed(
                    cartRepository.existsByGroupId(group.getId()), groupDto.getConfirmCurrencyChange());
        }

        group.setName(groupDto.getName());
        if (currencyChanged) {
            // currency_code ist updatable = false: nur per Update-Query schreiben, Feld für die Antwort nachziehen
            groupRepository.updateCurrencyCode(group.getId(), requestedCurrency);
            group.setCurrencyCode(requestedCurrency);
            groupCurrencyChangeRepository.save(new GroupCurrencyChange(
                    group.getId(), oldCurrency, requestedCurrency, user.getId(), Date.from(clock.instant())));
        }
        var updatedGroup = new GroupDto(groupRepository.save(group));
        notificationService.sendGroupUpdateNotification(group.getId(), updatedGroup);
        return updatedGroup;
    }

    /**
     * Nimmt einen Nutzer als Mitglied auf, ohne Prüfungen und ohne Notification (DIV-125): Mitgliedschaft, neue
     * MEMBER-Historie ab {@code membershipStart} (DIV-134: vom Aufrufer ermittelt, ggf. rückwirkend), Einkäufe eines
     * ehemaligen Mitglieds wieder sichtbar. Einziger Aufrufer ist der Beitritt
     * per Einladungscode (seit DIV-129 gibt es kein Hinzufügen per E-Mail mehr); Rechte, Sperren und Notification
     * verantwortet der Aufrufer in seiner Transaktion.
     */
    public GroupMembersDto addMemberInternal(Group group, User newMember, Date membershipStart) {
        group.addMember(newMember);
        groupMembershipHistoryService.startGroupMembershipForMember(newMember, group, membershipStart);
        setIsDeletedForCart(group, newMember, false);
        var saved = groupRepository.save(group);
        // die Abfrage flusht die neue Historienzeile vorher (FlushMode AUTO), der Beginn des Neuen ist also enthalten
        return new GroupMembersDto(saved, new UserDto(newMember),
                membershipStarts(gmhRepository.findByGroupIdAndMembershipEndIsNull(group.getId())));
    }

    /**
     * Entfernt ein Mitglied (Owner) bzw. tritt aus (das Mitglied selbst). Prüfungen vor jeder Änderung: zuerst Owner oder
     * der Betroffene selbst ({@code NOT_GROUP_OWNER}, auch für Außenstehende, die andere entfernen wollen), dann muss der
     * Angemeldete aktuell zur Gruppe gehören (DIV-54: sonst bestand ein Außenstehender oder ehemaliges Mitglied beim
     * „Austritt“ die Prüfung und lief in eine NullPointerException), zuletzt muss der zu Entfernende ein aktuelles
     * Mitglied und nicht der Owner sein und eine offene Historienzeile haben (DIV-53, DIV-55, DIV-53 Phase 4:
     * {@code NOT_GROUP_MEMBER}). Keine Gruppensperre: echt gleichzeitige Entfernungen desselben Mitglieds sind DIV-161.
     */
    @Transactional
    public GroupMembersDto removeMemberFromGroup(RemoveGroupMemberDto removeGroupMemberDto) throws UserNotFoundException,
            GroupNotFoundException, NotOwnerOfGroupException, NotOwnerOrMemberOfGroupException, NotMemberOfGroupException {
        var user = dataLoaderService.getAuthenticatedUser();
        var removedMember = dataLoaderService.loadUser(removeGroupMemberDto.getMember().getId());
        var group = dataLoaderService.loadGroup(removeGroupMemberDto.getId());
        verificationService.verifyIsOwnerOrMemberToRemove(user, removedMember, group);
        verificationService.verifyIsPartOfGroup(user, group);
        verificationService.verifyIsRemovableMember(removedMember, group);
        var history = gmhRepository.findByGroupIdAndMembershipEndIsNull(group.getId());
        verificationService.verifyHasOpenMembership(removedMember, history);

        group.removeMember(removedMember);
        groupMembershipHistoryService.finishGroupMembership(removedMember, group);
        setIsDeletedForCart(group, removedMember, true);

        deactivateCartTemplatesForUserAndGroup(removeGroupMemberDto.getMember().getId(), group.getId());

        // history: offene Zeilen vor dem Entfernen; die der Verbleibenden sind unverändert, der Entfernte steht nicht mehr in members
        var groupMemberDto = new GroupMembersDto(groupRepository.save(group), new UserDto(removedMember),
                membershipStarts(history));
        notificationService.sendGroupMemberRemovedNotification(
                history,
                groupMemberDto
        );
        return groupMemberDto;
    }

    /**
     * Gruppe mit allen Daten löschen (nur Owner). Sperrt die Gruppenzeile als ersten Gruppenzugriff (DIV-125): Ein
     * gleichzeitiger Beitritt per Code läuft danach ganz vor oder ganz nach der Löschung, die Mitglieder und Historie
     * werden nach dem Warten aktuell geladen.
     */
    @Transactional
    public void deleteGroup(Long id) throws UserNotFoundException, GroupNotFoundException, NotOwnerOfGroupException {
        var user = dataLoaderService.getAuthenticatedUser();
        var group = dataLoaderService.loadGroupForUpdate(id);
        var history = gmhRepository.findByGroupIdAndMembershipEndIsNull(group.getId());
        verificationService.verifyIsGroupOwner(user, group);
        var groupMembershipToRemove = dataLoaderService.loadMembershipHistoryForGroup(group.getId());
        if (!group.getMembers().isEmpty()) group.removeAllMembers();
        if (!groupMembershipToRemove.isEmpty()) gmhRepository.deleteAll(groupMembershipToRemove);
        if (!group.getCarts().isEmpty()) cartRepository.deleteAll(group.getCarts());
        // nach den Carts: cart.settlement_id verweist auf settlement (DIV-74)
        settlementRepository.deleteByGroupId(group.getId());
        if (!group.getCategories().isEmpty()) categoryRepository.deleteAll(group.getCategories());
        if (!group.getShoppingLists().isEmpty()) {
            group.getShoppingLists().forEach(list -> shoppingItemRepository.deleteAll(list.getShoppingItems()));
            shoppingListRepository.deleteAll(group.getShoppingLists());
        }
        cartTemplateRepository.deleteAll(cartTemplateRepository.findByGroupId(group.getId()));
        shoppingPurchaseRepository.deleteByGroupId(group.getId());
        groupInvitationRepository.deleteByGroupId(group.getId());
        groupRepository.deleteById(id);
        notificationService.sendGroupDeletedNotification(history, new GroupDto(group));
    }

    /**
     * Owner-Wechsel (nur bisheriger Owner). Sperrprotokoll (DIV-125): erst beide Nutzer in aufsteigender ID-Reihenfolge
     * ({@code FOR NO KEY UPDATE}), dann die Gruppe – der Wechsel schreibt History- und Mitgliedszeilen mit FK auf beide.
     * Eine offene Einladung der Gruppe wird widerrufen (E3): Der neue Owner entscheidet selbst über eine neue.
     * Der neue Owner muss aktuelles Mitglied sein (DIV-52): sonst 403 statt eines Fehlers beim Beenden seiner (nicht
     * vorhandenen) offenen Mitgliedschaft.
     */
    @Transactional
    public void changeGroupOwner(ChangeGroupOwnerDto changeGroupOwnerDto) throws UserNotFoundException, GroupNotFoundException,
            NotOwnerOfGroupException, NotMemberOfGroupException {
        var user = dataLoaderService.getAuthenticatedUser();
        var newOwnerId = changeGroupOwnerDto.getNewOwner().getId();
        for (var userId : new TreeSet<>(List.of(user.getId(), newOwnerId))) {
            dataLoaderService.lockUserNoKeyUpdate(userId);
        }
        var group = dataLoaderService.loadGroupForUpdate(changeGroupOwnerDto.getGroupId());
        var newGroupOwner = dataLoaderService.loadUser(newOwnerId);
        verificationService.verifyIsGroupOwner(user, group);
        verificationService.verifyIsCurrentGroupMember(newGroupOwner, group);

        group.removeMember(newGroupOwner);
        group.setOwner(newGroupOwner);
        group.addMember(user);
        groupMembershipHistoryService.changeGroupOwnerToMember(user, group);
        groupMembershipHistoryService.changeGroupMemberToOwner(newGroupOwner, group);
        groupRepository.save(group);
        groupInvitationRepository.revokeOpenByGroupId(group.getId(), LocalDateTime.ofInstant(clock.instant(), ZoneOffset.UTC),
                InvitationRevokeReason.OWNER_CHANGED);
        notificationService.sendGroupOwnerChangedNotification(group.getId(), newGroupOwner);
    }

    private void createDefaultCategories(Group group) {
        var defaultCategories = new String[]{
                "categories.default.go_out",
                "categories.default.settlement",
                "categories.default.gifts",
                "categories.default.grocery",
                "categories.default.restaurant",
                "categories.default.home",
                "categories.default.misc"
        };

        for (String categoryName : defaultCategories) {
            var category = new Category();
            category.setName(translator.translate(categoryName));
            category.setGroup(group);
            // Settlement-Kategorie per Kennzeichen statt Name (DIV-74)
            category.setSettlement(SettlementService.SETTLEMENT_CATEGORY_KEY.equals(categoryName));
            categoryRepository.save(category);
        }
    }

    public void setIsDeletedForCart(Group group, User member, boolean delete) {
        // DIV-74 (A11): Dieser Weg schreibt die Carts des Mitglieds komplett zurück. Erst alle Settlements der Gruppe
        // sperren, dann Carts laden – sonst könnte ein gleichzeitig geändertes Settlement-Paar mit Altwerten
        // überschrieben werden.
        settlementRepository.lockAllByGroupId(group.getId());
        var cartsOfMember = cartRepository.findCartsByGroupAndUser(group, member);
        if (!cartsOfMember.isEmpty()) {
            cartsOfMember.forEach(cart -> cart.setDeleted(delete));
            cartRepository.saveAll(cartsOfMember);
        }
    }

    private void deactivateCartTemplatesForUserAndGroup(Long userId, Long groupId) {
        var activeTemplates = cartTemplateRepository.findByUserIdAndGroupIdAndActiveTrue(userId, groupId);
        for (CartTemplate template : activeTemplates) {
            template.setActive(false);
            template.setEndDate(LocalDate.now(clock));
        }
        cartTemplateRepository.saveAll(activeTemplates);
    }
}
