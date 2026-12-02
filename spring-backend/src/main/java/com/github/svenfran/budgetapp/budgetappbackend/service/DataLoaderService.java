package com.github.svenfran.budgetapp.budgetappbackend.service;

import com.github.svenfran.budgetapp.budgetappbackend.entity.*;
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.*;
import com.github.svenfran.budgetapp.budgetappbackend.helper.EmailUtils;
import com.github.svenfran.budgetapp.budgetappbackend.repository.*;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.core.userdetails.UserDetails;
import org.springframework.stereotype.Service;

import java.util.Date;
import java.util.List;

@Service
public class DataLoaderService {

    private final GroupRepository groupRepository;

    private final CartRepository cartRepository;

    private final CategoryRepository categoryRepository;

    private final UserRepository userRepository;

    private final ShoppingListRepository shoppingListRepository;

    private final ShoppingItemRepository shoppingItemRepository;

    private final GroupMembershipHistoryRepository groupMembershipHistoryRepository;

    private final SettlementRepository settlementRepository;

    public DataLoaderService(GroupRepository groupRepository, CartRepository cartRepository,
                             CategoryRepository categoryRepository, UserRepository userRepository,
                             ShoppingListRepository shoppingListRepository,
                             ShoppingItemRepository shoppingItemRepository,
                             GroupMembershipHistoryRepository groupMembershipHistoryRepository,
                             SettlementRepository settlementRepository) {
        this.settlementRepository = settlementRepository;
        this.groupRepository = groupRepository;
        this.cartRepository = cartRepository;
        this.categoryRepository = categoryRepository;
        this.userRepository = userRepository;
        this.shoppingListRepository = shoppingListRepository;
        this.shoppingItemRepository = shoppingItemRepository;
        this.groupMembershipHistoryRepository = groupMembershipHistoryRepository;
    }

    public Group loadGroup(Long groupId) throws GroupNotFoundException {
        return groupRepository.findById(groupId)
                        .orElseThrow(() -> new GroupNotFoundException(String.format("Group with Id %s not found", groupId)));
    }

    public Cart loadCart(Long cartId) throws CartNotFoundException {
        return cartRepository.findById(cartId)
                        .orElseThrow(() -> new CartNotFoundException(String.format("Cart with Id %s not found", cartId)));
    }

    public List<Cart> loadCartListForGroup(Long groupId) {
        return cartRepository.findCartsByGroupIdOrderByDatePurchasedDesc(groupId);
    }

    public Category loadCategory(Long categoryId) throws CategoryNotFoundException {
        return categoryRepository.findById(categoryId)
                        .orElseThrow(() -> new CategoryNotFoundException(String.format("Category with Id %s not found", categoryId)));
    }

    public List<Category> loadCategoriesForGroup(Long groupId) {
        return categoryRepository.findAllByGroup_IdOrderByName(groupId);
    }

    /** Gruppe mit Zeilensperre laden (DIV-77, updateGroup); als erster Zugriff auf die Gruppe in der Transaktion aufrufen. */
    public Group loadGroupForUpdate(Long groupId) throws GroupNotFoundException {
        return groupRepository.findByIdForUpdate(groupId)
                        .orElseThrow(() -> new GroupNotFoundException(String.format("Group with Id %s not found", groupId)));
    }

    /** Settlement mit Zeilensperre laden (DIV-74); als erster Zugriff auf das Settlement in der Transaktion aufrufen. */
    public Settlement loadSettlementForUpdate(Long settlementId) throws SettlementNotFoundException {
        return settlementRepository.findByIdForUpdate(settlementId)
                        .orElseThrow(() -> new SettlementNotFoundException(String.format("Settlement with Id %s not found", settlementId)));
    }

    /**
     * Sperrt die Nutzerzeile gegen Kontolöschung und Login ({@code FOR UPDATE}) sowie gegen sich selbst, aber nicht
     * gegen Fremdschlüsselprüfungen ({@code FOR KEY SHARE}); lädt keine Entity (DIV-125). Vor der Gruppensperre aufrufen
     * (Sperrprotokoll Nutzer → Gruppen → Settlements → Carts), mehrere Nutzer in aufsteigender ID-Reihenfolge.
     */
    public void lockUserNoKeyUpdate(Long userId) throws UserNotFoundException {
        if (userRepository.lockForNoKeyUpdate(userId).isEmpty()) {
            throw new UserNotFoundException(String.format("User with Id %s not found", userId));
        }
    }

    /**
     * Prüft nach der Nutzersperre, ob {@code userId} noch der angemeldete Nutzer ist (DIV-125): Die aktuelle E-Mail in
     * der Datenbank muss der des Principals entsprechen – sonst wurde das Konto inzwischen gelöscht (anonymisiert) oder
     * die E-Mail geändert, und es gilt wie bei {@link #getAuthenticatedUser} {@link UserNotFoundException}.
     */
    public void verifyStillAuthenticatedUser(Long userId) throws UserNotFoundException {
        var principal = (UserDetails) SecurityContextHolder.getContext().getAuthentication().getPrincipal();
        var expected = EmailUtils.normalize(principal.getUsername());
        if (!userRepository.findEmailById(userId).map(expected::equals).orElse(false)) {
            throw new UserNotFoundException(String.format("User with Id %s not found", userId));
        }
    }

    public User loadUser(Long userId) throws UserNotFoundException {
        return userRepository.findById(userId)
                        .orElseThrow(() -> new UserNotFoundException(String.format("User with Id %s not found", userId)));
    }

    public User loadUserByEmail(String email) throws UserNotFoundException {
        return userRepository.findByEmail(EmailUtils.normalize(email))
                .orElseThrow(() -> new UserNotFoundException(String.format("User with email %s not found", email)));
    }

    public int getMemberCountForCartByDatePurchasedAndGroup(Date datePurchased, Long groupId) {
        return cartRepository.getGroupMemberCountForCartDatePurchased(datePurchased, groupId);
    }

    public ShoppingList loadShoppingList(Long listId) throws ShoppingListNotFoundException {
        return shoppingListRepository.findById(listId)
                        .orElseThrow(() -> new ShoppingListNotFoundException(String.format("Shoppinglist with Id %s not found", listId)));
    }

    public ShoppingItem loadShoppingItem(Long itemId) throws ShoppingItemNotFoundException {
        return shoppingItemRepository.findById(itemId)
                        .orElseThrow(() -> new ShoppingItemNotFoundException(String.format("Shoppingitem with Id %s not found", itemId)));
    }

    public List<GroupMembershipHistory> loadMembershipHistoryForGroup(Long groupId) {
        return groupMembershipHistoryRepository.findByGroupId(groupId);
    }

    public List<GroupMembershipHistory> loadMembershipHistoryForGroupAndUser(Long groupId, Long userId) {
        return groupMembershipHistoryRepository.findByGroupIdAndUserId(groupId, userId);
    }

    public User getAuthenticatedUser() throws UserNotFoundException {
        UserDetails userDetails = (UserDetails) SecurityContextHolder
                .getContext()
                .getAuthentication()
                .getPrincipal();

        return userRepository.findByEmail(EmailUtils.normalize(userDetails.getUsername()))
                .orElseThrow(() -> new UserNotFoundException(String.format("User with email %s not found", userDetails.getUsername())));
    }

}
