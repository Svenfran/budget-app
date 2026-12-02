package com.github.svenfran.budgetapp.budgetappbackend.service;

import com.github.svenfran.budgetapp.budgetappbackend.constants.SessionRevokeReason;
import com.github.svenfran.budgetapp.budgetappbackend.constants.UserEnum;
import com.github.svenfran.budgetapp.budgetappbackend.dto.GroupDto;
import com.github.svenfran.budgetapp.budgetappbackend.dto.PasswordChangeDto;
import com.github.svenfran.budgetapp.budgetappbackend.dto.UserDto;
import com.github.svenfran.budgetapp.budgetappbackend.entity.CartTemplate;
import com.github.svenfran.budgetapp.budgetappbackend.entity.Group;
import com.github.svenfran.budgetapp.budgetappbackend.entity.User;
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.*;
import com.github.svenfran.budgetapp.budgetappbackend.helper.EmailUtils;
import com.github.svenfran.budgetapp.budgetappbackend.repository.*;
import liquibase.repackaged.org.apache.commons.lang3.RandomStringUtils;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.validation.BindingResult;

import java.time.Clock;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.TreeSet;

/**
 * Profilaktionen. Passwortänderung, E-Mail-Änderung und Konto löschen beenden alle Sessions des Nutzers (DIV-65, E4;
 * der Passwort-Reset liegt seit DIV-121 in {@link PasswordResetCodeService}): Sie sperren zuerst die Nutzerzeile
 * (erster Zugriff auf die Entity, feste Reihenfolge Nutzer vor Sessions) und widerrufen bzw. löschen die Sessions in
 * derselben Transaktion. Ein paralleler Login wartet auf die
 * Sperre und prüft danach das neue Passwort bzw. findet die alte E-Mail nicht mehr - oder er war vorher fertig, dann
 * trifft der Widerruf auch seine Session. E-Mail-Änderung und Konto löschen verwerfen zusätzlich einen offenen
 * Reset-Code (DIV-121).
 */
@Service
public class UserProfileService {

    private final UserRepository userRepository;

    private final DataLoaderService dataLoaderService;

    private final GroupService groupService;

    private final CartRepository cartRepository;

    private final GroupRepository groupRepository;

    private final CategoryRepository categoryRepository;

    private final ShoppingListRepository shoppingListRepository;

    private final ShoppingItemRepository shoppingItemRepository;

    private final ShoppingPurchaseRepository shoppingPurchaseRepository;

    private final SettlementRepository settlementRepository;

    private final GroupMembershipHistoryService gmhService;

    private final PasswordEncoder passwordEncoder;

    private final VerificationService verificationService;

    private final CartTemplateRepository cartTemplateRepository;

    private final NotificationService notificationService;

    private final GroupMembershipHistoryRepository gmhRepository;

    private final Clock clock;

    private final AuthSessionService authSessionService;

    private final PasswordResetCodeRepository passwordResetCodeRepository;

    private final GroupInvitationRepository groupInvitationRepository;

    public UserProfileService(UserRepository userRepository, DataLoaderService dataLoaderService,
                              GroupService groupService, CartRepository cartRepository, GroupRepository groupRepository,
                              CategoryRepository categoryRepository, ShoppingListRepository shoppingListRepository,
                              ShoppingItemRepository shoppingItemRepository,
                              ShoppingPurchaseRepository shoppingPurchaseRepository, SettlementRepository settlementRepository,
                              GroupMembershipHistoryService gmhService,
                              PasswordEncoder passwordEncoder, VerificationService verificationService,
                              CartTemplateRepository cartTemplateRepository, NotificationService notificationService,
                              GroupMembershipHistoryRepository gmhRepository,
                              Clock clock, AuthSessionService authSessionService,
                              PasswordResetCodeRepository passwordResetCodeRepository,
                              GroupInvitationRepository groupInvitationRepository) {
        this.userRepository = userRepository;
        this.dataLoaderService = dataLoaderService;
        this.groupService = groupService;
        this.cartRepository = cartRepository;
        this.groupRepository = groupRepository;
        this.categoryRepository = categoryRepository;
        this.shoppingListRepository = shoppingListRepository;
        this.shoppingItemRepository = shoppingItemRepository;
        this.shoppingPurchaseRepository = shoppingPurchaseRepository;
        this.settlementRepository = settlementRepository;
        this.gmhService = gmhService;
        this.passwordEncoder = passwordEncoder;
        this.verificationService = verificationService;
        this.cartTemplateRepository = cartTemplateRepository;
        this.notificationService = notificationService;
        this.gmhRepository = gmhRepository;
        this.clock = clock;
        this.authSessionService = authSessionService;
        this.passwordResetCodeRepository = passwordResetCodeRepository;
        this.groupInvitationRepository = groupInvitationRepository;
    }

    /**
     * Konto löschen: eigene Gruppen löschen, aus den übrigen austreten, Sessions und Reset-Code entfernen, Nutzer
     * anonymisieren.
     * <p>
     * Sperrprotokoll (DIV-125): Nutzer ({@code FOR UPDATE}) → alle betroffenen Gruppen in aufsteigender ID-Reihenfolge →
     * erst dann Änderungen. Die Gruppen-IDs kommen aus skalaren Abfragen, und alle Gruppen werden gesperrt, bevor eine
     * Beziehung berührt wird – sonst lüde z. B. {@code removeAllMembers} eine spätere Gruppe vor ihrer Sperre in den
     * Persistence Context. Die Rolle (Owner/Mitglied) wird erst nach der Sperre entschieden: Ein gleichzeitiger
     * Owner-Wechsel oder Beitritt ist dann bereits committet oder wartet auf diese Transaktion.
     */
    @Transactional
    public void deleteUserProfile(Long userId) throws UserNotFoundException, UserIsNotAuthenticatedUser {
        var userDelete = lockUser(userId);
        var userAuth = dataLoaderService.getAuthenticatedUser();
        verificationService.verifyIsAuthenticatedUser(userDelete, userAuth);

        var groupIds = new TreeSet<Long>(groupRepository.findGroupIdsByOwnerId(userDelete.getId()));
        groupIds.addAll(groupRepository.findGroupIdsByMemberId(userDelete.getId()));
        var lockedGroups = new ArrayList<Group>();
        for (var groupId : groupIds) {
            groupRepository.findByIdForUpdate(groupId).ifPresent(lockedGroups::add);
        }

        for (var group : lockedGroups) {
            if (group.getOwner().getId().equals(userDelete.getId())) {
                deleteGroupAsOwner(group);
            } else if (group.getMembers().stream().anyMatch(member -> member.getId().equals(userDelete.getId()))) {
                removeUserFromGroup(group, userDelete);
            }
        }

        authSessionService.deleteAllForUser(userDelete);
        // Der Nutzer wird nur anonymisiert (Ersatzadresse vorhersagbar): ein offener Reset-Code darf nicht gültig bleiben (DIV-121)
        passwordResetCodeRepository.deleteByUserId(userDelete.getId());
        anonymizeUser(userDelete);
    }

    /** Sperrt die Nutzerzeile (DIV-65); muss der erste Zugriff auf die Entity in der Transaktion sein. */
    private User lockUser(Long userId) throws UserNotFoundException {
        return userRepository.findByIdForUpdate(userId)
                .orElseThrow(() -> new UserNotFoundException(String.format("User with Id %s not found", userId)));
    }

    private void deleteGroupAsOwner(Group group) throws UserNotFoundException {
        var history = gmhRepository.findByGroupIdAndMembershipEndIsNull(group.getId());

        dataLoaderService.loadMembershipHistoryForGroup(group.getId())
                .forEach(gmh -> gmh.setGroupId(null));

        gmhService.deleteGroupMembershipHistoryWhereGroupIdIsNull();

        group.removeAllMembers();
        cartRepository.deleteAll(group.getCarts());
        // nach den Carts: cart.settlement_id verweist auf settlement (DIV-74)
        settlementRepository.deleteByGroupId(group.getId());
        categoryRepository.deleteAll(group.getCategories());
        cartTemplateRepository.deleteAll(cartTemplateRepository.findByGroupId(group.getId()));

        group.getShoppingLists().forEach(list ->
                shoppingItemRepository.deleteAll(list.getShoppingItems())
        );

        shoppingListRepository.deleteAll(group.getShoppingLists());
        shoppingPurchaseRepository.deleteByGroupId(group.getId());
        groupInvitationRepository.deleteByGroupId(group.getId());
        groupRepository.deleteById(group.getId());

        notificationService.sendGroupDeletedNotification(history, new GroupDto(group));
    }

    private void removeUserFromGroup(Group group, User user) {
        group.removeMember(user);
        gmhService.finishGroupMembership(user, group);
        groupService.setIsDeletedForCart(group, user, true);
        var templates = cartTemplateRepository.findByUserIdAndGroupIdAndActiveTrue(user.getId(), group.getId());
        for (CartTemplate cartTemplate : templates) {
            cartTemplate.setEndDate(LocalDate.now(clock));
            cartTemplate.setActive(false);
            cartTemplateRepository.save(cartTemplate);
        }
    }

    private void anonymizeUser(User user) {
        user.setName(UserEnum.USER_DELETED.getName());
        user.setEmail("deleted_" + user.getId() + "@example.com");
        user.setPassword(passwordEncoder.encode(RandomStringUtils.randomAlphanumeric(8)));
        userRepository.save(user);
    }

    public UserDto changeUserName(UserDto userDto) throws UserNotFoundException, UserIsNotAuthenticatedUser, UserNameNotAllowedException {
        var userAuth = dataLoaderService.getAuthenticatedUser();
        var userChange = dataLoaderService.loadUser(userDto.getId());
        verificationService.verifyIsAuthenticatedUser(userChange, userAuth);
        // Umgebende Leerzeichen (z. B. von der Tastatur-Autovervollständigung) nicht mitspeichern
        var userName = userDto.getUserName() == null ? null : userDto.getUserName().trim();
        // Namen sind nicht eindeutig (DIV-124)
        verificationService.verifyUserNameIsAllowed(userName);
        userChange.setName(userName);
        return new UserDto(userRepository.save(userChange), userChange.getEmail());
    }

    @Transactional
    public UserDto changeUserEmail(UserDto userDto, BindingResult bindingResult) throws UserNotFoundException, UserIsNotAuthenticatedUser, UserAlreadyExistException, InvalidEmailException {
        var userChange = lockUser(userDto.getId());
        var userAuth = dataLoaderService.getAuthenticatedUser();
        verificationService.verifyIsAuthenticatedUser(userChange, userAuth);
        verificationService.verifyEmailIsValid(bindingResult, "userEmail");
        // Same address as before after normalization (e.g. only case differs): nothing to change
        if (EmailUtils.normalize(userDto.getUserEmail()).equals(userChange.getEmail())) {
            return new UserDto(userChange, userChange.getEmail());
        }
        verificationService.verifyEmailNotExists(userDto.getUserEmail());
        userChange.setEmail(userDto.getUserEmail());
        var saved = userRepository.save(userChange);
        authSessionService.revokeAllSessions(saved, SessionRevokeReason.EMAIL_CHANGED);
        // Ein an die alte Adresse gemailter Reset-Code belegt nicht den Besitz der neuen (DIV-121)
        passwordResetCodeRepository.deleteByUserId(saved.getId());
        return new UserDto(saved, saved.getEmail());
    }

    @Transactional
    public void changePassword(PasswordChangeDto passwordChangeDto) throws UserNotFoundException, UserIsNotAuthenticatedUser, WrongPasswordException, InvalidPasswordException {
        var userPwChange = lockUser(passwordChangeDto.getUserId());
        var userAuth = dataLoaderService.getAuthenticatedUser();
        verificationService.verifyIsAuthenticatedUser(userPwChange, userAuth);
        verificationService.verifyIsCorrectPassword(userPwChange, passwordChangeDto.getOldPassword());
        // Nach der Prüfung des alten Passworts: ein falsches altes Passwort bleibt INCORRECT_PASSWORD (DIV-121, X2)
        verificationService.verifyNewPasswordIsValid(passwordChangeDto.getNewPassword());
        userPwChange.setPassword(passwordEncoder.encode(passwordChangeDto.getNewPassword()));
        userRepository.save(userPwChange);
        authSessionService.revokeAllSessions(userPwChange, SessionRevokeReason.PASSWORD_CHANGED);
    }
}
